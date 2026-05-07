// ═══════════════════════════════════════════════════════════════════════════════
// public/graphWorker.js
// Dedicated background thread for heavy O(V+E) graph topology calculations.
// Keeps the main UI thread at 60fps even on 100k-row datasets.
// ═══════════════════════════════════════════════════════════════════════════════
// ═══════════════════════════════════════════════════════════════════════════════

const ENGINE_CONFIG = {
  ENGINE_VERSION: "RTX-AML-1.4.0",
  RT001_MAX_DEPTH: 6,
  RT001_VARIANCE_THRESHOLD: 0.40,
  RT002_HUB_MIN_DEG: 10,
  RT002_HUB_PERCENTILE: 0.95,
  RT003_VELOCITY_WINDOW_MS: 5 * 60 * 1000,
  RT003_VELOCITY_MIN_COUNT: 3,
  RT003_VELOCITY_UNIFORM_VARIANCE: 0.05,
  RT004_COLLUSION_VOL: 100_000,
  RT005_PT_MIN_VOL: 10_000,
  RT005_PT_WINDOW_MS: 24 * 60 * 60 * 1000,
  RT005_PT_RATIO: 0.95,
  RT006_SCATTER_LUMP: 500_000,
  RT006_SCATTER_FANOUT: 20,
  RT006_SCATTER_RATIO: 0.90,
  RT007_COMM_MIN_SIZE: 8,
  RT007_COMM_MAX_SIZE: 80,
  RT007_COMM_MIN_DENSITY: 0.08
};

function buildGraph(txs) {
  const nm = new Map();
  const ensure = id => {
    if (!nm.has(id)) nm.set(id, {
      id, inDeg: 0, outDeg: 0, totalVolIn: 0, totalVolOut: 0,
      firstSeen: Infinity, lastSeen: -Infinity, totalIn: 0, totalOut: 0,
      firstCreditTime: Infinity, lastDebitTime: -Infinity,
      maxSingleInflow: 0, outNeighbors: new Set()
    });
    return nm.get(id);
  };

  const edges = txs.map((tx, idx) => {
    const s = ensure(tx.sender), t = ensure(tx.receiver);
    const amt = tx.amount || 0;

    s.outDeg++; t.inDeg++; s.totalVolOut += amt; t.totalVolIn += amt;
    s.totalOut += amt; t.totalIn += amt;

    if (amt > t.maxSingleInflow) t.maxSingleInflow = amt;
    s.outNeighbors.add(tx.receiver);

    const ts = tx.timestamp ? new Date(tx.timestamp).getTime() : null;
    if (ts && !isNaN(ts)) {
      s.firstSeen = Math.min(s.firstSeen, ts); s.lastSeen = Math.max(s.lastSeen, ts);
      t.firstSeen = Math.min(t.firstSeen, ts); t.lastSeen = Math.max(t.lastSeen, ts);
      if (ts < t.firstCreditTime) t.firstCreditTime = ts;
      if (ts > s.lastDebitTime) s.lastDebitTime = ts;
    }
    return { source: tx.sender, target: tx.receiver, amount: amt, timestamp: tx.timestamp || null, channel: tx.channel || "MPESA", idx };
  });

  const nodes = Array.from(nm.values()).map(n => ({
    id: n.id, inDeg: n.inDeg, outDeg: n.outDeg,
    totalVolIn: n.totalVolIn, totalVolOut: n.totalVolOut,
    totalIn: n.totalIn, totalOut: n.totalOut,
    maxSingleInflow: n.maxSingleInflow,
    deg: n.inDeg + n.outDeg,
    firstSeen: n.firstSeen === Infinity ? null : n.firstSeen,
    lastSeen: n.lastSeen === -Infinity ? null : n.lastSeen,
    firstCreditTime: n.firstCreditTime === Infinity ? null : n.firstCreditTime,
    lastDebitTime: n.lastDebitTime === -Infinity ? null : n.lastDebitTime,
    outDistinct: n.outNeighbors.size
  }));

  return { nodes, edges };
}

function detectPatterns(txs, nodes, edges, trustedEntities = new Set()) {
  const stampSample = txs.filter(tx => tx.timestamp).slice(0, 50);
  const hasPreciseTime = stampSample.length === 0 || stampSample.some(tx => {
    const d = new Date(tx.timestamp);
    return d.getHours() !== 0 || d.getMinutes() !== 0 || d.getSeconds() !== 0;
  });

  const pm = new Map();
  const velocityNodes = new Set(), velocityPairs = [];

  if (hasPreciseTime) {
    txs.forEach(tx => {
      if (!tx.timestamp) return; const t = new Date(tx.timestamp).getTime(); if (isNaN(t)) return;
      const k = `${tx.sender}→${tx.receiver}`; if (!pm.has(k)) pm.set(k, []); pm.get(k).push({ t, amount: tx.amount || 0 });
    });
    pm.forEach((ents, pair) => {
      ents.sort((a, b) => a.t - b.t); let best = { count: 0, si: 0, ei: 0 }, j = 0;
      for (let i = 0; i < ents.length; i++) { while (j < ents.length && ents[j].t - ents[i].t <= ENGINE_CONFIG.RT003_VELOCITY_WINDOW_MS) j++; if (j - i > best.count) best = { count: j - i, si: i, ei: j - 1 }; }
      if (best.count >= ENGINE_CONFIG.RT003_VELOCITY_MIN_COUNT) {
        const [from, to] = pair.split("→"); velocityNodes.add(from); velocityNodes.add(to);
        const amounts = ents.slice(best.si, best.ei + 1).map(e => e.amount);
        const maxA = Math.max(...amounts), minA = Math.min(...amounts);
        velocityPairs.push({ pair, from, to, count: best.count, amounts, timeSpanMs: ents[best.ei].t - ents[best.si].t, isUniform: maxA > 0 && (maxA - minA) / maxA < ENGINE_CONFIG.RT003_VELOCITY_UNIFORM_VARIANCE });
      }
    });
  }

  // ── RT-001: Forensic Temporal Ring Detection (Time-Forward DFS) ──
  const edgeAdj = new Map(nodes.map(n => [n.id, []]));
  edges.forEach(e => { if (e.amount > 0) edgeAdj.get(e.source).push(e); });

  const cycles = new Set();
  const MAX_DEPTH = ENGINE_CONFIG.RT001_MAX_DEPTH;
  const VARIANCE_THRESHOLD = ENGINE_CONFIG.RT001_VARIANCE_THRESHOLD;
  
  const nodeIdx = new Map(nodes.map((n, i) => [n.id, i]));
  
  nodes.forEach(startNode => {
    const sIdx = nodeIdx.get(startNode.id);
    const stk = [[startNode.id, [], [startNode.id]]];
    
    while(stk.length > 0) {
      const [curr, pathEdges, visited] = stk.pop();
      if (pathEdges.length >= MAX_DEPTH) continue;
      
      const nbs = edgeAdj.get(curr) || [];
      for (let i = 0; i < nbs.length; i++) {
        const edge = nbs[i];
        const nextNode = edge.target;
        const nIdx = nodeIdx.get(nextNode);
        
        // Symmetry breaking: only search paths where all intermediate nodes have index > startNode
        if (nIdx < sIdx) continue;
        
        // Chronological Constraint
        if (pathEdges.length > 0 && edge.timestamp) {
          const lastEdge = pathEdges[pathEdges.length - 1];
          if (lastEdge.timestamp) {
            const t1 = new Date(lastEdge.timestamp).getTime();
            const t2 = new Date(edge.timestamp).getTime();
            if (t2 < t1) continue;
          }
        }
        
        if (nextNode === startNode.id) {
          // Closed loop back to origin
          const loopEdges = [...pathEdges, edge];
          const amounts = loopEdges.map(e => e.amount);
          const maxAmt = Math.max(...amounts);
          const minAmt = Math.min(...amounts);
          // Amount Consistency Heuristic
          if (maxAmt > 0 && (minAmt / maxAmt) >= VARIANCE_THRESHOLD) {
            loopEdges.forEach(e => { cycles.add(e.source); cycles.add(e.target); });
          }
          continue;
        }
        
        if (!visited.includes(nextNode)) {
          stk.push([nextNode, [...pathEdges, edge], [...visited, nextNode]]);
        }
      }
    }
  });

  const passthroughNodes = new Set();
  const PT_MIN_VOL = ENGINE_CONFIG.RT005_PT_MIN_VOL;
  const PT_WINDOW_MS = ENGINE_CONFIG.RT005_PT_WINDOW_MS;
  nodes.forEach(n => {
    if (trustedEntities.has(n.id)) return;
    const inV = n.totalIn || 0, outV = n.totalOut || 0;
    if (inV < PT_MIN_VOL || outV < PT_MIN_VOL) return;
    const ratio = Math.min(inV, outV) / Math.max(inV, outV);
    if (ratio <= ENGINE_CONFIG.RT005_PT_RATIO) return;
    if (n.firstCreditTime != null && n.lastDebitTime != null) {
      if (n.lastDebitTime - n.firstCreditTime > PT_WINDOW_MS) return;
    }
    passthroughNodes.add(n.id);
  });

  const scatterNodes = new Set();
  const SCATTER_LUMP = ENGINE_CONFIG.RT006_SCATTER_LUMP;
  const SCATTER_FANOUT = ENGINE_CONFIG.RT006_SCATTER_FANOUT;
  nodes.forEach(n => {
    if (trustedEntities.has(n.id)) return;
    if ((n.maxSingleInflow || 0) < SCATTER_LUMP) return;
    if ((n.outDistinct || 0) <= SCATTER_FANOUT) return;
    if ((n.totalOut || 0) < ENGINE_CONFIG.RT006_SCATTER_RATIO * (n.maxSingleInflow || 0)) return;
    scatterNodes.add(n.id);
  });

  // ── RT-007: Dense Community Detection (Louvain Modularity Phase 1) ──
  const degrees = new Map();
  nodes.forEach(n => degrees.set(n.id, 0));
  const undirAdj = new Map(nodes.map(n => [n.id, []]));
  
  edges.forEach(e => {
    undirAdj.get(e.source).push(e.target);
    undirAdj.get(e.target).push(e.source);
    degrees.set(e.source, degrees.get(e.source) + 1);
    degrees.set(e.target, degrees.get(e.target) + 1);
  });
  
  const m2 = edges.length * 2;
  const comms = new Map();
  const commTot = new Map();
  
  nodes.forEach(n => {
    comms.set(n.id, n.id);
    commTot.set(n.id, degrees.get(n.id));
  });

  if (m2 > 0) {
    let improved = true;
    let iter = 0;
    while(improved && iter < 7) {
      improved = false;
      iter++;
      // Deterministic evaluation order: highest degree first, then alphabetical by ID.
      // This guarantees absolute forensic reproducibility and prevents the "random shuffle" volatility.
      const shuffled = [...nodes].sort((a, b) => (b.deg - a.deg) || a.id.localeCompare(b.id));
      for (let i=0; i<shuffled.length; i++) {
        const u = shuffled[i].id;
        const deg_u = degrees.get(u);
        if (deg_u === 0) continue;
        
        const currentComm = comms.get(u);
        const commKIn = new Map();
        
        const nbs = undirAdj.get(u) || [];
        nbs.forEach(v => {
          const c = comms.get(v);
          commKIn.set(c, (commKIn.get(c) || 0) + 1);
        });
        
        const tot_curr = commTot.get(currentComm) - deg_u;
        const k_in_curr = commKIn.get(currentComm) || 0;
        const dQ_curr = k_in_curr - (tot_curr * deg_u) / m2;
        
        let bestComm = currentComm;
        let bestDelta = 0;
        
        commKIn.forEach((k_in, c) => {
          if (c === currentComm) return;
          const tot_c = commTot.get(c);
          const dQ = k_in - (tot_c * deg_u) / m2;
          const netDelta = dQ - dQ_curr;
          if (netDelta > bestDelta) {
            bestDelta = netDelta;
            bestComm = c;
          }
        });
        
        if (bestComm !== currentComm) {
          comms.set(u, bestComm);
          commTot.set(currentComm, tot_curr);
          commTot.set(bestComm, commTot.get(bestComm) + deg_u);
          improved = true;
        }
      }
    }
  }
  
  const commGroups = new Map();
  comms.forEach((c, u) => {
    if (!commGroups.has(c)) commGroups.set(c, new Set());
    commGroups.get(c).add(u);
  });
  
  const denseCommunities = [];
  const denseNodes = new Set();
  
  commGroups.forEach((comm) => {
    if (comm.size >= ENGINE_CONFIG.RT007_COMM_MIN_SIZE && comm.size <= ENGINE_CONFIG.RT007_COMM_MAX_SIZE) {
      let internalEdges = 0;
      comm.forEach(u => {
        const uniqueNeighbors = new Set(undirAdj.get(u) || []);
        uniqueNeighbors.forEach(v => { 
          // Only count each undirected edge once
          if (comm.has(v) && u < v) internalEdges++; 
        });
      });
      const possibleEdges = (comm.size * (comm.size - 1)) / 2;
      const density = Math.min(1.0, internalEdges / possibleEdges);
      
      if (density >= ENGINE_CONFIG.RT007_COMM_MIN_DENSITY) {
        denseCommunities.push({
          nodes: [...comm],
          size: comm.size,
          densityScore: Math.round(density * 100)
        });
        comm.forEach(u => denseNodes.add(u));
      }
    }
  });

  denseCommunities.sort((a,b) => b.densityScore - a.densityScore);

  // ── RT-002: Relative Hub Detection & Suppression ──
  const degreesArray = nodes.map(n => n.deg).sort((a,b) => a - b);
  const p95Idx = Math.floor(degreesArray.length * ENGINE_CONFIG.RT002_HUB_PERCENTILE);
  const p95Deg = degreesArray[p95Idx] || 0;
  const hubThreshold = Math.max(ENGINE_CONFIG.RT002_HUB_MIN_DEG, p95Deg);

  const rawHubs = new Set(nodes.filter(n => n.deg >= hubThreshold || n.inDeg >= ENGINE_CONFIG.RT002_HUB_MIN_DEG).map(n => n.id));
  
  const hubs = new Set();
  const verifiedHubs = new Set();
  
  rawHubs.forEach(id => {
    if (cycles.has(id)) return; // Suppress hubs already in rings
    if (denseNodes.has(id)) return; // Suppress hubs already in dense communities
    
    if (trustedEntities.has(id)) {
      verifiedHubs.add(id);
    } else {
      hubs.add(id);
    }
  });

  // ── RT-004: Agent Collusion Risk (now runs after Hub suppression) ──
  const COLLUSION_VOL_THRESHOLD = ENGINE_CONFIG.RT004_COLLUSION_VOL;
  const highConfidenceSmurf = new Set(velocityPairs.filter(p => p.isUniform || p.amounts.reduce((a, b) => a + b, 0) >= COLLUSION_VOL_THRESHOLD).flatMap(p => [p.from, p.to]));
  const collusionNodes = new Set();
  hubs.forEach(hubId => {
    edges.forEach(e => {
      if ((e.target === hubId || e.source === hubId) && (highConfidenceSmurf.has(e.source) || highConfidenceSmurf.has(e.target))) {
        collusionNodes.add(hubId);
        if (highConfidenceSmurf.has(e.source)) collusionNodes.add(e.source);
        if (highConfidenceSmurf.has(e.target)) collusionNodes.add(e.target);
      }
    });
  });

  return { hubs, verifiedHubs, velocityNodes, velocityPairs, cycles, collusionNodes, passthroughNodes, scatterNodes, denseCommunities, denseNodes, hasPreciseTime };
}

// ── Web Worker Handshake (with hard error containment) ──
self.onerror = (e) => {
  try { self.postMessage({ __error: true, message: (e && e.message) || "Unknown worker error" }); } catch { }
};

self.onmessage = async function (e) {
  try {
    const { txs, trustedEntitiesArray } = e.data || {};
    if (!Array.isArray(txs)) {
      self.postMessage({ __error: true, message: "Worker received malformed payload (txs not an array)" });
      return;
    }
    const trustedEntities = new Set(trustedEntitiesArray || []);

    const { nodes, edges } = buildGraph(txs);
    const pats = detectPatterns(txs, nodes, edges, trustedEntities);

    let rulesetHash = "NOCRYPTO-FALLBACK";
    try {
      // Cryptographically stable serialization: Alphabetically sort keys before stringifying
      const sortedKeys = Object.keys(ENGINE_CONFIG).sort();
      const stableConfig = {};
      sortedKeys.forEach(k => stableConfig[k] = ENGINE_CONFIG[k]);
      
      const configStr = JSON.stringify(stableConfig);
      const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(configStr));
      rulesetHash = Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase().slice(0, 16);
    } catch { }

    self.postMessage({
      nodes,
      edges,
      pats: {
        hubs: [...pats.hubs],
        verifiedHubs: [...pats.verifiedHubs],
        velocityNodes: [...pats.velocityNodes],
        velocityPairs: pats.velocityPairs,
        cycles: [...pats.cycles],
        collusionNodes: [...pats.collusionNodes],
        passthroughNodes: [...pats.passthroughNodes],
        scatterNodes: [...pats.scatterNodes],
        denseCommunities: pats.denseCommunities,
        denseNodes: [...pats.denseNodes],
        hasPreciseTime: pats.hasPreciseTime,
        ENGINE_VERSION: ENGINE_CONFIG.ENGINE_VERSION,
        RULESET_SHA256: rulesetHash
      }
    });
  } catch (err) {
    self.postMessage({ __error: true, message: (err && err.message) || "Worker crashed during analysis" });
  }
};
