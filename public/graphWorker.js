// ═══════════════════════════════════════════════════════════════════════════════
// public/graphWorker.js
// Dedicated background thread for heavy O(V+E) graph topology calculations.
// Keeps the main UI thread at 60fps even on 100k-row datasets.
// ═══════════════════════════════════════════════════════════════════════════════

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
  const avg = nodes.reduce((s, n) => s + n.deg, 0) / (nodes.length || 1);
  const allHubs = new Set(nodes.filter(n => n.deg >= Math.max(4, avg * 2) || n.inDeg >= 4).map(n => n.id));
  const hubs = new Set([...allHubs].filter(id => !trustedEntities.has(id)));
  const verifiedHubs = new Set([...allHubs].filter(id => trustedEntities.has(id)));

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
      for (let i = 0; i < ents.length; i++) { while (j < ents.length && ents[j].t - ents[i].t <= 5 * 60 * 1000) j++; if (j - i > best.count) best = { count: j - i, si: i, ei: j - 1 }; }
      if (best.count >= 3) {
        const [from, to] = pair.split("→"); velocityNodes.add(from); velocityNodes.add(to);
        const amounts = ents.slice(best.si, best.ei + 1).map(e => e.amount);
        const maxA = Math.max(...amounts), minA = Math.min(...amounts);
        velocityPairs.push({ pair, from, to, count: best.count, amounts, timeSpanMs: ents[best.ei].t - ents[best.si].t, isUniform: maxA > 0 && (maxA - minA) / maxA < 0.05 });
      }
    });
  }

  const adj = new Map(nodes.map(n => [n.id, []]));
  edges.forEach(e => adj.get(e.source)?.push(e.target));
  const visited = new Set(), recStack = new Set(), cycles = new Set();
  nodes.forEach(start => {
    if (visited.has(start.id)) return;
    const path = [start.id], ps = new Set([start.id]), stk = [[start.id, [...(adj.get(start.id) || [])], path, ps]];
    visited.add(start.id); recStack.add(start.id);
    while (stk.length) {
      const fr = stk[stk.length - 1]; const [nId, nbs] = fr;
      if (!nbs.length) { recStack.delete(nId); fr[2].pop(); fr[3].delete(nId); stk.pop(); continue; }
      const nb = nbs.shift();
      if (!visited.has(nb)) { visited.add(nb); recStack.add(nb); fr[2].push(nb); fr[3].add(nb); stk.push([nb, [...(adj.get(nb) || [])], fr[2], fr[3]]); }
      else if (recStack.has(nb)) { const ci = fr[2].indexOf(nb); if (ci !== -1) fr[2].slice(ci).forEach(n => cycles.add(n)); }
    }
  });

  const COLLUSION_VOL_THRESHOLD = 100_000;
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

  const passthroughNodes = new Set();
  const PT_MIN_VOL = 10_000;
  const PT_WINDOW_MS = 24 * 60 * 60 * 1000;
  nodes.forEach(n => {
    if (trustedEntities.has(n.id)) return;
    const inV = n.totalIn || 0, outV = n.totalOut || 0;
    if (inV < PT_MIN_VOL || outV < PT_MIN_VOL) return;
    const ratio = Math.min(inV, outV) / Math.max(inV, outV);
    if (ratio <= 0.95) return;
    if (n.firstCreditTime != null && n.lastDebitTime != null) {
      if (n.lastDebitTime - n.firstCreditTime > PT_WINDOW_MS) return;
    }
    passthroughNodes.add(n.id);
  });

  const scatterNodes = new Set();
  const SCATTER_LUMP = 500_000;
  const SCATTER_FANOUT = 20;
  nodes.forEach(n => {
    if (trustedEntities.has(n.id)) return;
    if ((n.maxSingleInflow || 0) < SCATTER_LUMP) return;
    if ((n.outDistinct || 0) <= SCATTER_FANOUT) return;
    if ((n.totalOut || 0) < 0.9 * (n.maxSingleInflow || 0)) return;
    scatterNodes.add(n.id);
  });

  return { hubs, verifiedHubs, velocityNodes, velocityPairs, cycles, collusionNodes, passthroughNodes, scatterNodes, hasPreciseTime };
}

// ── Web Worker Handshake (with hard error containment) ──
self.onerror = (e) => {
  try { self.postMessage({ __error: true, message: (e && e.message) || "Unknown worker error" }); } catch { }
};

self.onmessage = function (e) {
  try {
    const { txs, trustedEntitiesArray } = e.data || {};
    if (!Array.isArray(txs)) {
      self.postMessage({ __error: true, message: "Worker received malformed payload (txs not an array)" });
      return;
    }
    const trustedEntities = new Set(trustedEntitiesArray || []);

    const { nodes, edges } = buildGraph(txs);
    const pats = detectPatterns(txs, nodes, edges, trustedEntities);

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
        hasPreciseTime: pats.hasPreciseTime
      }
    });
  } catch (err) {
    self.postMessage({ __error: true, message: (err && err.message) || "Worker crashed during analysis" });
  }
};
