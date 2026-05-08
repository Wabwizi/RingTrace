// ═══════════════════════════════════════════════════════════════════════════════
// public/graphWorker.js
// Dedicated background thread for heavy O(V+E) graph topology calculations.
// Keeps the main UI thread at 60fps even on 100k-row datasets.
// ═══════════════════════════════════════════════════════════════════════════════
// ═══════════════════════════════════════════════════════════════════════════════

let ENGINE_CONFIG = {
  ENGINE_VERSION: "RTX-AML-1.5.0-HYBRID",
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
  RT007_COMM_MIN_DENSITY: 0.08,
  
  // NEW: RT-008 30-Day Rolling Aggregate (Structuring Evasion)
  RT008_30_DAY_WINDOW_MS: 30 * 24 * 60 * 60 * 1000,
  RT008_30_DAY_MIN_VOL: 800_000,
  RT008_30_DAY_MAX_VOL: 3_000_000,
  RT008_30_DAY_MIN_COUNT: 3,

  // NEW: Z-Score Statistical Engine (Floating-Point Deterministic)
  STAT_Z_THRESHOLD: 3.0,        // Flag as outlier
  STAT_ESCALATION_Z: 3.5,       // Bump deterministic rule to CRITICAL
  STAT_PRECISION: 4,            // Rounding decimal places to ensure cross-browser determinism
  STAT_MIN_VARIANCE_DEGREE: 1.5,
  STAT_MIN_VARIANCE_VOLUME: 10000.0
};

// Cryptographically stable rounding function
function roundTo(val, dec) {
    return Number(val.toFixed(dec));
}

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

    const ts = tx.ts;
    if (ts && !isNaN(ts)) {
      s.firstSeen = Math.min(s.firstSeen, ts); s.lastSeen = Math.max(s.lastSeen, ts);
      t.firstSeen = Math.min(t.firstSeen, ts); t.lastSeen = Math.max(t.lastSeen, ts);
      if (ts < t.firstCreditTime) t.firstCreditTime = ts;
      if (ts > s.lastDebitTime) s.lastDebitTime = ts;
    }
    return { source: tx.sender, target: tx.receiver, amount: amt, timestamp: tx.timestamp || null, ts: tx.ts, channel: tx.channel || "MPESA", idx };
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

  // ═══════════════════════════════════════════════════════════════════════════════
  // NEW: WELFORD'S ONLINE ALGORITHM (Numerically Stable Z-Scores)
  // ═══════════════════════════════════════════════════════════════════════════════
  let n = 0, meanVol = 0, M2Vol = 0, meanDeg = 0, M2Deg = 0;
  let rawMeanVol = 0, rawM2Vol = 0; // For variance floor guard in KES
  
  nodes.forEach(node => {
      n += 1;
      const rawVol = (node.totalIn || 0) + (node.totalOut || 0);
      const vol = Math.log10(rawVol + 1); // Log transform for power-law normalization
      const deg = node.deg;

      // Welford's Method (Log Volume)
      const deltaVol = vol - meanVol;
      meanVol += deltaVol / n;
      M2Vol += deltaVol * (vol - meanVol);

      // Welford's Method (Raw Volume)
      const rawDeltaVol = rawVol - rawMeanVol;
      rawMeanVol += rawDeltaVol / n;
      rawM2Vol += rawDeltaVol * (rawVol - rawMeanVol);

      const deltaDeg = deg - meanDeg;
      meanDeg += deltaDeg / n;
      M2Deg += deltaDeg * (deg - meanDeg);
  });

  // Using population variance (n) rather than sample variance (n-1)
  // because the dataset represents the full population of analyzed transactions.
  const varVol = n > 0 ? M2Vol / n : 0;
  const rawVarVol = n > 0 ? rawM2Vol / n : 0;
  const varDeg = n > 0 ? M2Deg / n : 0;
  const stdVol = Math.sqrt(varVol);
  const rawStdVol = Math.sqrt(rawVarVol);
  const stdDeg = Math.sqrt(varDeg);

  // Variance Floor Guard (The Payroll Trap) - Checked against RAW KES variance
  const hasSufficientVariance = nodes.length >= 30 && (rawStdVol >= ENGINE_CONFIG.STAT_MIN_VARIANCE_VOLUME || stdDeg >= ENGINE_CONFIG.STAT_MIN_VARIANCE_DEGREE);
  
  const zScoreAnomalies = new Set();
  const zScoreEscalations = new Set();
  
  if (hasSufficientVariance) {
      nodes.forEach(node => {
          const rawVol = (node.totalIn || 0) + (node.totalOut || 0);
          const vol = Math.log10(rawVol + 1);
          
          const zVol = rawStdVol >= ENGINE_CONFIG.STAT_MIN_VARIANCE_VOLUME
              ? roundTo((vol - meanVol) / stdVol, ENGINE_CONFIG.STAT_PRECISION)
              : 0;

          const zDeg = stdDeg >= ENGINE_CONFIG.STAT_MIN_VARIANCE_DEGREE
              ? roundTo((node.deg - meanDeg) / stdDeg, ENGINE_CONFIG.STAT_PRECISION)
              : 0;
          
          node.zVol = zVol;
          node.zDeg = zDeg;
          
          const maxZ = Math.max(zVol, zDeg);
          
          if (!trustedEntities.has(node.id)) {
              if (maxZ >= ENGINE_CONFIG.STAT_ESCALATION_Z) zScoreEscalations.add(node.id);
              else if (maxZ >= ENGINE_CONFIG.STAT_Z_THRESHOLD) zScoreAnomalies.add(node.id);
          }
      });
  }

  // ═══════════════════════════════════════════════════════════════════════════════
  // NEW: RT-008 30-Day Rolling Aggregate Structuring
  // ═══════════════════════════════════════════════════════════════════════════════
  const pairTxMap = new Map();
  txs.forEach(t => {
      if(!t.timestamp || t.amount <= 0) return;
      if(trustedEntities.has(t.sender) || trustedEntities.has(t.receiver)) return;
      const k = `${t.sender}|${t.receiver}`;
      if(!pairTxMap.has(k)) pairTxMap.set(k, []);
      pairTxMap.get(k).push(t);
  });

  let rt008Pairs = [];
  const rt008Nodes = new Set();

  if (hasPreciseTime) {
      const dedupedRT008 = new Map();
      pairTxMap.forEach((txList, pairKey) => {
          txList.sort((a,b) => a.ts - b.ts);
          let left = 0;
          let windowVol = 0;
          
          for (let right = 0; right < txList.length; right++) {
              windowVol += txList[right].amount;
              const rightT = txList[right].ts;
              
              // Shrink window from the left if it exceeds 30 days
              while (left <= right) {
                  const leftT = txList[left].ts;
                  if (rightT - leftT > ENGINE_CONFIG.RT008_30_DAY_WINDOW_MS) {
                      windowVol -= txList[left].amount;
                      left++;
                  } else {
                      break;
                  }
              }
              
              const count = right - left + 1;
              if (count >= ENGINE_CONFIG.RT008_30_DAY_MIN_COUNT && 
                  windowVol >= ENGINE_CONFIG.RT008_30_DAY_MIN_VOL && 
                  windowVol <= ENGINE_CONFIG.RT008_30_DAY_MAX_VOL) {
                  
                  const [s, r] = pairKey.split("|");
                  rt008Nodes.add(s);
                  rt008Nodes.add(r);
                  
                  const p = {from: s, to: r, count, volume: windowVol, startT: txList[left].ts, endT: rightT};
                  if (!dedupedRT008.has(pairKey) || p.volume > dedupedRT008.get(pairKey).volume) {
                      dedupedRT008.set(pairKey, p);
                  }
              }
          }
      });
      rt008Pairs = [...dedupedRT008.values()];
  }

  const pm = new Map();
  const velocityNodes = new Set(), velocityPairs = [];

  if (hasPreciseTime) {
    txs.forEach(tx => {
      if (tx.ts == null || isNaN(tx.ts)) return; const t = tx.ts;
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
    const stk = [[startNode.id, [], new Set([startNode.id])]];
    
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
        if (pathEdges.length > 0 && edge.ts != null) {
          const lastEdge = pathEdges[pathEdges.length - 1];
          if (lastEdge.ts != null) {
            const t1 = lastEdge.ts;
            const t2 = edge.ts;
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
        
        if (!visited.has(nextNode)) {
          const nextVisited = new Set(visited);
          nextVisited.add(nextNode);
          stk.push([nextNode, [...pathEdges, edge], nextVisited]);
        }
      }
    }
  });

  const passthroughNodes = new Set();
  const PT_MIN_VOL = ENGINE_CONFIG.RT005_PT_MIN_VOL;
  const PT_WINDOW_MS = ENGINE_CONFIG.RT005_PT_WINDOW_MS;
  const TRUSTED_EXEMPTION_RATIO = 0.80; // 80% of flow must involve trusted entities to be exempted

  const trustedInMap = new Map();
  const trustedOutMap = new Map();
  edges.forEach(e => {
    if (trustedEntities.has(e.source)) {
      trustedInMap.set(e.target, (trustedInMap.get(e.target) || 0) + e.amount);
    }
    if (trustedEntities.has(e.target)) {
      trustedOutMap.set(e.source, (trustedOutMap.get(e.source) || 0) + e.amount);
    }
  });

  nodes.forEach(n => {
    if (trustedEntities.has(n.id)) return;
    
    const inV = n.totalIn || 0, outV = n.totalOut || 0;
    if (inV < PT_MIN_VOL || outV < PT_MIN_VOL) return;
    
    const ratio = Math.min(inV, outV) / Math.max(inV, outV);
    if (ratio <= ENGINE_CONFIG.RT005_PT_RATIO) return;
    
    if (n.firstCreditTime != null && n.lastDebitTime != null) {
      if (n.lastDebitTime - n.firstCreditTime > PT_WINDOW_MS) return;
    }
    
    // ── NEW: The Salary & Living Expense Exemption ──
    const trustedIn = trustedInMap.get(n.id) || 0;
    const trustedOut = trustedOutMap.get(n.id) || 0;
    
    if (inV > 0 && outV > 0) {
      if ((trustedIn / inV >= TRUSTED_EXEMPTION_RATIO) && (trustedOut / outV >= TRUSTED_EXEMPTION_RATIO)) {
        return; // Exempted
      }
    }

    passthroughNodes.add(n.id);
  });

  const scatterNodes = new Set();
  const SCATTER_LUMP = ENGINE_CONFIG.RT006_SCATTER_LUMP;
  const SCATTER_FANOUT = ENGINE_CONFIG.RT006_SCATTER_FANOUT;
  nodes.forEach(n => {
    if (trustedEntities.has(n.id)) return;
    if ((n.maxSingleInflow || 0) < SCATTER_LUMP) return;
    if ((n.outDistinct || 0) < SCATTER_FANOUT) return;
    if ((n.totalOut || 0) < ENGINE_CONFIG.RT006_SCATTER_RATIO * (n.maxSingleInflow || 0)) return;
    scatterNodes.add(n.id);
  });

  // ── RT-007: Dense Community Detection (Louvain Modularity Phase 1) ──
  const degrees = new Map();
  nodes.forEach(n => degrees.set(n.id, 0));
  const undirAdj = new Map(nodes.map(n => [n.id, []]));
  
  let m2 = 0; // NEW: Track valid edge mass for modularity math
  
  edges.forEach(e => {
    // 🛡️ THE FIX: Do not allow Trusted Entities to act as gravity wells
    if (trustedEntities.has(e.source) || trustedEntities.has(e.target)) return;

    undirAdj.get(e.source).push(e.target);
    undirAdj.get(e.target).push(e.source);
    degrees.set(e.source, degrees.get(e.source) + 1);
    degrees.set(e.target, degrees.get(e.target) + 1);
    m2 += 2;
  });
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
      
      // A pure star graph (like a merchant and its customers) has exactly (N - 1) edges.
      // A true mule ring is a mesh, meaning it has redundant intersecting edges.
      // We enforce that the community must be more connected than a simple tree.
      const isMesh = internalEdges >= comm.size * 1.25;
      
      if (density >= ENGINE_CONFIG.RT007_COMM_MIN_DENSITY && isMesh) {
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
  const undirectedEdges = new Map(nodes.map(n => [n.id, []]));
  edges.forEach(e => {
    undirectedEdges.get(e.source).push(e);
    undirectedEdges.get(e.target).push(e);
  });
  
  hubs.forEach(hubId => {
    const incidentEdges = undirectedEdges.get(hubId) || [];
    incidentEdges.forEach(e => {
      if (highConfidenceSmurf.has(e.source) || highConfidenceSmurf.has(e.target)) {
        collusionNodes.add(hubId);
        if (highConfidenceSmurf.has(e.source)) collusionNodes.add(e.source);
        if (highConfidenceSmurf.has(e.target)) collusionNodes.add(e.target);
      }
    });
  });

  const statMeta = {
    meanVol, stdVol, rawStdVol, meanDeg, stdDeg, varianceEnabled: hasSufficientVariance
  };

  return { hubs, verifiedHubs, velocityNodes, velocityPairs, cycles, collusionNodes, passthroughNodes, scatterNodes, denseCommunities, denseNodes, hasPreciseTime, rt008Pairs, rt008Nodes, zScoreAnomalies, zScoreEscalations, hasSufficientVariance, statMeta };
}

// ── Web Worker Handshake (with hard error containment) ──
self.onerror = (e) => {
  try { self.postMessage({ __error: true, message: (e && e.message) || "Unknown worker error" }); } catch { }
};

self.onmessage = async function (e) {
  try {
    const { txs, trustedEntitiesArray, engineConfig } = e.data || {};
    if (engineConfig) Object.assign(ENGINE_CONFIG, engineConfig);
    
    if (!Array.isArray(txs)) {
      self.postMessage({ __error: true, message: "Worker received malformed payload (txs not an array)" });
      return;
    }
    
    // Precompile timestamps for O(1) integer access
    for (let i = 0; i < txs.length; i++) {
      if (txs[i].timestamp) {
        const parsed = new Date(txs[i].timestamp).getTime();
        txs[i].ts = Number.isFinite(parsed) ? parsed : null;
      } else {
        txs[i].ts = null;
      }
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
        rt008Pairs: pats.rt008Pairs,
        rt008Nodes: [...pats.rt008Nodes],
        zScoreAnomalies: [...pats.zScoreAnomalies],
        zScoreEscalations: [...pats.zScoreEscalations],
        hasSufficientVariance: pats.hasSufficientVariance,
        hasPreciseTime: pats.hasPreciseTime,
        statMeta: pats.statMeta,
        ENGINE_VERSION: ENGINE_CONFIG.ENGINE_VERSION,
        RULESET_SHA256: rulesetHash
      }
    });
  } catch (err) {
    self.postMessage({ __error: true, message: (err && err.message) || "Worker crashed during analysis" });
  }
};
