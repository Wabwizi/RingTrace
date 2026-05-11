
  let resolveCurrent = null;
  let rejectCurrent = null;
  const self = {
    onmessage: null,
    postMessage: (msg) => {
      if (msg.__progress) return; // ignore progress
      if (msg.__error) {
         if (rejectCurrent) rejectCurrent(new Error(msg.message));
         return;
      }
      if (resolveCurrent) resolveCurrent(msg);
    }
  };
  // ═══════════════════════════════════════════════════════════════════════════════
// public/graphWorker.js
// Dedicated background thread for heavy O(V+E) graph topology calculations.
// FORENSIC CONSENSUS ENGINE v6.0
// ═══════════════════════════════════════════════════════════════════════════════

let ENGINE_CONFIG = {
  ENGINE_VERSION: "RTX-AML-6.1.0-PRECISION",

  // RT-001 Anti-Hallucination Parameters (added v6.1)
  // MAX_RING_SIZE: hard node-count cap — any cycle with more nodes is silently dropped.
  // MAX_CYCLES_REPORT: top-K gate — only K highest-confidence distinct rings reach pats.cycles.
  // DFS maxSteps is now hardcoded inside detectRT001 (1200/160 vs old 2500/240).
  RT001_MAX_RING_SIZE: 12,
  RT001_MAX_CYCLES_REPORT: 20,

  // Phase 0: Behavioral Fingerprinting
  PROFILE_MIN_TRANSACTIONS_FOR_RHYTHM: 4,
  PROFILE_SCATTER_RECENCY_WINDOW_MS: 72 * 3600000,
  PROFILE_SCATTER_RECENCY_EXPANSION: 2.5,
  PROFILE_TEMPORAL_MUTATION_THRESHOLD: 0.45,
  
  // Phase 1: Trust Diffusion
  TRUST_DIFFUSION_ALPHA: 0.5,
  TRUST_DIFFUSION_ITERATIONS: 6,
  TRUST_ARCHETYPE_BONUS: 0.3,
  TRUST_TEMPORAL_DECAY_MS: 30 * 24 * 3600000, // 30 day decay half-life
  TRUST_HOP_ATTENUATION: 0.85, // Each hop away from a seed reduces max possible trust
  
  // RT-001: Tightened Ring Detection
  RT001_AMOUNT_CONSISTENCY: 0.65,
  RT001_MAX_DEPTH: 7,
  RT001_MAX_STEPS: 2500, // Limit DFS steps per start node to prevent hang
  RT001_TEMPORAL_TIGHTNESS_4H: 0.25,
  
  // RT-002: Peer-normalized Hubs
  RT002_HUB_PERCENTILE: 0.985,
  RT002_HUB_MIN_DEG: 20,
  
  // RT-003: Multi-window Velocity
  RT003_WINDOWS: [
    {ms: 300000, minCount: 3, weight: 1.0},        // 5 min burst
    {ms: 1800000, minCount: 5, weight: 0.75},      // 30 min rapid
    {ms: 7200000, minCount: 8, weight: 0.5},       // 2 hr session
    {ms: 86400000, minCount: 15, weight: 0.25}     // 24 hr daily
  ],
  RT003_CTR_PROXIMITY_LOWER: 800000,
  RT003_CTR_PROXIMITY_UPPER: 1100000,
  
  // RT-004: Direction-aware Collusion
  RT004_REQUIRE_INBOUND_HUB: true,
  RT004_MIN_VALID_SMURFS: 2,
  RT004_HUB_FLOWBIAS_THRESHOLD: -0.3,
  
  // RT-005: Counterparty-gated Passthrough
  RT005_MAX_OUT_COUNTERPARTIES: 8,
  RT005_PT_RATIO: 0.95,
  RT005_MAX_WINDOW_H: 72,
  
  // RT-006: Recency-required Scatter
  RT006_REQUIRE_RECENT_SCATTER: true,
  RT006_SCATTER_LUMP: 500000,
  RT006_SCATTER_FANOUT: 20,
  RT006_SCATTER_RATIO: 0.90,
  
  // RT-007: Enhanced Community Validation
  RT007_COMM_MIN_SIZE: 8,
  RT007_COMM_MAX_SIZE: 80,
  RT007_MIN_AVG_VOLUME_PER_MEMBER: 50000,
  RT007_MIN_DENSITY: 0.12,
  
  // RT-008: Sub-threshold Aggregate
  RT008_MAX_INDIVIDUAL_AMOUNT: 950000,
  RT008_MIN_SUB_THRESHOLD_FRACTION: 0.80,
  RT008_30_DAY_MIN_VOL: 800000,
  RT008_30_DAY_MAX_VOL: 3000000,
  // RT-010: Betweenness Centrality — Bridge / Coordinator Node Detection
  // Catches the "mastermind" node that sits between clusters and routes money
  // without necessarily having high degree or being in an obvious ring.
  // Uses full Brandes algorithm on small graphs; stratified sampling on large ones.
  RT010_BC_SAMPLE: 200,        // source nodes to sample for large-graph approximation
  RT010_BC_PERCENTILE: 0.98,   // flag nodes in the top 2% of betweenness scores
  RT010_BC_MIN_SCORE: 0.005,   // absolute floor — prevents flagging in degenerate graphs

  RT008_30_DAY_WINDOW_MS: 30 * 24 * 60 * 60 * 1000,
  RT008_MIN_COUNT: 3,

  // RT-009: Temporal Cascade
  RT009_MAX_HOPS: 4,
  RT009_MAX_DELAY_MS: 4 * 3600000,
  
  // Phase 3 & 4: Confidence & Escalation
  CONFIDENCE_TRIGGER_THRESHOLD: 0.25,
  CONFIDENCE_MIN_STANDALONE: 0.60,
  CORROBORATION_STRONG_THRESHOLD: 1.8,
  
  // Z-Score: Peer-group normalized
  STAT_Z_THRESHOLD: 3.0,
  STAT_ESCALATION_Z: 3.5,
  STAT_PRECISION: 4,
  STAT_MIN_VARIANCE_DEGREE: 1.5,
  STAT_MIN_VARIANCE_VOLUME: 10000.0,
  STAT_MIN_MAD_SIGMA: 5000.0,   // MAD-based σ floor — fires on payroll outliers where std≈0
};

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
      maxSingleInflow: 0, outNeighbors: new Set(), inNeighbors: new Set()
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
    t.inNeighbors.add(tx.sender);

    const ts = tx.ts;
    if (ts && !isNaN(ts)) {
      s.firstSeen = Math.min(s.firstSeen, ts); s.lastSeen = Math.max(s.lastSeen, ts);
      t.firstSeen = Math.min(t.firstSeen, ts); t.lastSeen = Math.max(t.lastSeen, ts);
      if (ts < t.firstCreditTime) t.firstCreditTime = ts;
      if (ts > s.lastDebitTime) s.lastDebitTime = ts;
    }
    return { source: tx.sender, target: tx.receiver, amount: amt, ts: tx.ts, channel: tx.channel || "MPESA", idx };
  });

  const nodes = Array.from(nm.values()).map(n => ({
    ...n,
    deg: n.inDeg + n.outDeg,
    firstSeen: n.firstSeen === Infinity ? null : n.firstSeen,
    lastSeen: n.lastSeen === -Infinity ? null : n.lastSeen,
    firstCreditTime: n.firstCreditTime === Infinity ? null : n.firstCreditTime,
    lastDebitTime: n.lastDebitTime === -Infinity ? null : n.lastDebitTime,
    outDistinct: n.outNeighbors.size,
    inDistinct: n.inNeighbors.size
  }));

  return { nodes, edges };
}

// ============================================================================
// PHASE 0: ENTITY BEHAVIORAL FINGERPRINTING (Blended Probabilistic)
// ============================================================================
function buildEntityProfiles(nodes, txs) {
  const nodeTimelines = new Map();
  txs.forEach(tx => {
    if (!nodeTimelines.has(tx.sender)) nodeTimelines.set(tx.sender, []);
    if (!nodeTimelines.has(tx.receiver)) nodeTimelines.set(tx.receiver, []);
    nodeTimelines.get(tx.sender).push({ts: tx.ts, amount: tx.amount, cp: tx.receiver, dir: 'out'});
    nodeTimelines.get(tx.receiver).push({ts: tx.ts, amount: tx.amount, cp: tx.sender, dir: 'in'});
  });

  const profiles = new Map();
  
  nodes.forEach(node => {
    const timeline = (nodeTimelines.get(node.id) || []).sort((a,b) => a.ts - b.ts);
    
    // Amount Distribution
    const amounts = timeline.map(t => t.amount).filter(a => a > 0);
    const amountMean = amounts.length ? amounts.reduce((a,b) => a+b, 0) / amounts.length : 0;
    const amountCV = amountMean > 0 
      ? Math.sqrt(amounts.map(a => Math.pow(a - amountMean, 2)).reduce((a,b)=>a+b,0) / amounts.length) / amountMean
      : 0;
    
    const amountBuckets = new Map();
    amounts.forEach(a => {
      const bucket = Math.floor(Math.log10(a + 1));
      amountBuckets.set(bucket, (amountBuckets.get(bucket) || 0) + 1);
    });
    const amountEntropy = [...amountBuckets.values()].reduce((H, count) => {
      const p = count / amounts.length;
      return H - p * Math.log2(p);
    }, 0);
    
    // Temporal Rhythm
    const timestamps = timeline.map(t => t.ts).filter(Boolean);
    let rhythmEntropy = 0;
    let periodicity = 0;
    let isPeriodicEmitter = false;
    
    if (timestamps.length >= 4) {
      const intervals = [];
      for (let i = 1; i < timestamps.length; i++) {
        intervals.push(timestamps[i] - timestamps[i-1]);
      }
      const intervalBuckets = new Map();
      intervals.forEach(iv => {
        const hourBucket = Math.floor(iv / 3600000);
        intervalBuckets.set(hourBucket, (intervalBuckets.get(hourBucket) || 0) + 1);
      });
      rhythmEntropy = [...intervalBuckets.values()].reduce((H, count) => {
        const p = count / intervals.length;
        return H - p * Math.log2(p);
      }, 0);
      
      const weeklyCount = intervals.filter(iv => Math.abs(iv - 7*86400000) < 2*86400000).length;
      const monthlyCount = intervals.filter(iv => Math.abs(iv - 30*86400000) < 5*86400000).length;
      if (weeklyCount / intervals.length > 0.4) { periodicity = 7*86400000; isPeriodicEmitter = true; }
      if (monthlyCount / intervals.length > 0.35) { periodicity = 30*86400000; isPeriodicEmitter = true; }
    }
    
    // Counterparty Diversity
    const outCounterparties = new Map();
    const inCounterparties = new Map();
    timeline.forEach(t => {
      if (t.dir === 'out') outCounterparties.set(t.cp, (outCounterparties.get(t.cp)||0)+1);
      else inCounterparties.set(t.cp, (inCounterparties.get(t.cp)||0)+1);
    });
    
    const outRepeatRate = outCounterparties.size > 0
      ? [...outCounterparties.values()].filter(c => c > 1).length / outCounterparties.size
      : 0;
      
    const totalOutCp = [...outCounterparties.values()].reduce((a,b)=>a+b,0);
    const cpEntropyOut = totalOutCp > 0 ? [...outCounterparties.values()].reduce((H, count) => {
      const p = count / totalOutCp;
      return H - p * Math.log2(p);
    }, 0) : 0;
    
    // Flow Bias
    const totalVol = (node.totalIn || 0) + (node.totalOut || 0);
    const flowBias = totalVol > 0 ? ((node.totalOut || 0) - (node.totalIn || 0)) / totalVol : 0;
    
    // Time of Day
    const hourBuckets = new Array(24).fill(0);
    timestamps.forEach(ts => {
      hourBuckets[new Date(ts).getUTCHours()]++;
    });
    const earlyMorningFraction = (hourBuckets[0] + hourBuckets[1] + hourBuckets[2] + hourBuckets[3] + hourBuckets[4]) 
      / Math.max(1, timestamps.length);
    
    // Scatter Recency
    let scatterIsRecent = false;
    let newRecipientRate = 1.0;
    if (node.maxSingleInflow > 0) {
      const largeInflowTime = timeline.find(t => t.dir === 'in' && t.amount === node.maxSingleInflow)?.ts;
      if (largeInflowTime) {
        const postInflowOutflows = timeline.filter(t => 
          t.dir === 'out' && t.ts != null && t.ts > largeInflowTime && t.ts - largeInflowTime < ENGINE_CONFIG.PROFILE_SCATTER_RECENCY_WINDOW_MS
        );
        const preInflowDistinctOut = new Set(
          timeline.filter(t => t.dir === 'out' && t.ts != null && t.ts < largeInflowTime).map(t => t.cp)
        );
        const postInflowDistinctOut = new Set(postInflowOutflows.map(t => t.cp));
        
        let newRecipients = 0;
        postInflowDistinctOut.forEach(cp => {
           if (!preInflowDistinctOut.has(cp)) newRecipients++;
        });
        if (postInflowDistinctOut.size > 0) {
           newRecipientRate = newRecipients / postInflowDistinctOut.size;
        }

        scatterIsRecent = postInflowDistinctOut.size > preInflowDistinctOut.size * ENGINE_CONFIG.PROFILE_SCATTER_RECENCY_EXPANSION && postInflowDistinctOut.size >= 15;
      }
    }
    
    // Blended Archetype Classification
    // Instead of winner-takes-all, we store probabilities for blended reasoning.
    const rawScores = {
      payroll_disburser: 0,
      mobile_agent: 0,
      merchant_collector: 0,
      individual_consumer: 0,
      sacco_cooperative: 0,
      pass_through_legit: 0,
    };
    
    // Payroll disburser
    if (isPeriodicEmitter && amountCV < 0.15) rawScores.payroll_disburser += 40;
    if (flowBias > 0.6 && outCounterparties.size > 10) rawScores.payroll_disburser += 30;
    if (outRepeatRate > 0.7) rawScores.payroll_disburser += 20;
    if (amountEntropy < 1.0) rawScores.payroll_disburser += 10;
    
    // Mobile agent
    if (timeline.length > 50 && Math.abs(flowBias) < 0.2) rawScores.mobile_agent += 40;
    if (amountEntropy > 2.5 && cpEntropyOut > 3.0) rawScores.mobile_agent += 35;
    if (earlyMorningFraction < 0.05 && rhythmEntropy > 2.0) rawScores.mobile_agent += 25;
    
    // Merchant collector
    if (inCounterparties.size > 20 && flowBias < -0.4) rawScores.merchant_collector += 45;
    if (amountEntropy > 1.8 && outCounterparties.size < inCounterparties.size * 0.2) rawScores.merchant_collector += 35;
    if (!isPeriodicEmitter && amountCV > 0.3) rawScores.merchant_collector += 20;
    
    // Individual consumer
    if (timeline.length < 30 && flowBias > 0.3) rawScores.individual_consumer += 40;
    if (rhythmEntropy > 2.0 && amountCV > 0.4) rawScores.individual_consumer += 35;
    if (inCounterparties.size < 5) rawScores.individual_consumer += 25;
    
    // SACCO
    if (isPeriodicEmitter && Math.abs(flowBias) < 0.3 && inCounterparties.size > 20) rawScores.sacco_cooperative += 45;
    if (periodicity === 30*86400000 && amountCV < 0.2) rawScores.sacco_cooperative += 35;
    
    // Pass-through legit
    if (Math.abs(flowBias) < 0.1 && outCounterparties.size < 5 && inCounterparties.size < 5) rawScores.pass_through_legit += 50;
    if (!isPeriodicEmitter && timeline.length < 20) rawScores.pass_through_legit += 30;

    // Additional Archetypes
    rawScores.school_fee_collector = 0;
    rawScores.loan_disburser = 0;
    rawScores.bill_payment_aggregator = 0;
    rawScores.ngo_disburser = 0;
    rawScores.landlord_collector = 0;
    rawScores.government_disburser = 0;

    if (inCounterparties.size > 50 && (new Date().getUTCMonth() === 0 || new Date().getUTCMonth() === 4 || new Date().getUTCMonth() === 8)) rawScores.school_fee_collector += 30;
    if (isPeriodicEmitter && outCounterparties.size > 50 && amountCV < 0.2) rawScores.government_disburser += 25;
    if (inCounterparties.size > 30 && flowBias < -0.2 && periodicity === 30*86400000) rawScores.landlord_collector += 35;
    
    // Normalize into proper probability distribution (sum-to-1)
    // Previous /100 normalization allowed multiple archetypes at 1.0 simultaneously,
    // causing unstable suppression blending. Sum-normalization ensures a valid distribution.
    const normalize = (scores) => {
      const total = Object.values(scores).reduce((s, v) => s + v, 0);
      const p = {};
      if (total > 0) {
        Object.keys(scores).forEach(k => { p[k] = scores[k] / total; });
      } else {
        Object.keys(scores).forEach(k => { p[k] = 0; });
      }
      return p;
    };
    
    const probabilities = normalize(rawScores);
    
    // Threshold 0.25 = meaningful dominance
    const getDominant = (probs) => {
      let dom = 'unknown', maxP = 0;
      Object.entries(probs).forEach(([k,v]) => {
        if (v > maxP && v >= 0.25) { dom = k; maxP = v; }
      });
      return { dom, maxP };
    };

    const { dom: dominant, maxP } = getDominant(probabilities);

    // Temporal Mutation Detection (Drift)
    let isTemporalMutant = false;
    let mutationReason = "";
    if (timeline.length >= 20) {
      const mid = Math.floor(timeline.length / 2);
      const firstHalf = timeline.slice(0, mid);
      const secondHalf = timeline.slice(mid);
      
      const getVol = (tl) => tl.reduce((s,t) => s + t.amount, 0);
      const getBias = (tl, vol) => {
        const out = tl.filter(t => t.dir === 'out').reduce((s,t) => s + t.amount, 0);
        const in_ = tl.filter(t => t.dir === 'in').reduce((s,t) => s + t.amount, 0);
        return vol > 0 ? (out - in_) / vol : 0;
      };

      const v1 = getVol(firstHalf), v2 = getVol(secondHalf);
      const b1 = getBias(firstHalf, v1), b2 = getBias(secondHalf, v2);
      
      if (Math.abs(b1 - b2) > ENGINE_CONFIG.PROFILE_TEMPORAL_MUTATION_THRESHOLD) {
        isTemporalMutant = true;
        mutationReason = `Flow bias shifted from ${b1.toFixed(2)} to ${b2.toFixed(2)}.`;
      }
      
      // Check for archetype shift (e.g. consumer -> agent)
      // This is a simplified version, ideally we'd re-run the full scoring for both halves.
    }

    // Data quality metric for unknown archetype confidence penalty
    const dataQuality = Math.min(1.0, timeline.length / 10);

    profiles.set(node.id, {
      amountCV, amountEntropy, rhythmEntropy, isPeriodicEmitter, periodicity,
      outRepeatRate, cpEntropyOut, flowBias, earlyMorningFraction, scatterIsRecent,
      newRecipientRate,
      inCpCount: inCounterparties.size, outCpCount: outCounterparties.size,
      probabilities,
      archetype: dominant,
      archetypeScore: maxP,
      neighborLegitimacyScore: 0, // Calculated in Phase 1
      isTemporalMutant,
      mutationReason,
      dataQuality
    });
  });
  
  return profiles;
}

// ============================================================================
// PHASE 1: TRUST DIFFUSION (Directional, Edge-weighted)
// ============================================================================
function computeTrustDiffusion(nodes, edges, txs, trustedEntities, profiles) {
  const trust = new Map(nodes.map(n => [n.id, trustedEntities.has(n.id) ? 1.0 : 0.0]));
  
  // Track min-distance from trusted seed to apply hop-based attenuation (Anti-Poisoning)
  const distance = new Map(nodes.map(n => [n.id, trustedEntities.has(n.id) ? 0 : Infinity]));
  const adj = new Map(nodes.map(n => [n.id, []]));
  edges.forEach(e => {
    adj.get(e.source).push(e.target);
    adj.get(e.target).push(e.source);
  });
  
  // Simple BFS for distances
  const q = [...trustedEntities];
  while(q.length > 0) {
    const u = q.shift();
    const d = distance.get(u);
    (adj.get(u) || []).forEach(v => {
      if (distance.get(v) === Infinity) {
        distance.set(v, d + 1);
        q.push(v);
      }
    });
  }

  // Asymmetric trust: Trust flows better AGAINST the flow of money (receivers of trusted money are more trusted).
  // We add temporal decay: relationships that haven't been active recently carry less trust.
  const adjWeight = new Map(nodes.map(n => [n.id, new Map()]));
  const latestTs = txs.length > 0 ? Math.max(...txs.map(t => t.ts || 0)) : Date.now();

  edges.forEach(e => {
    const s = e.source, t = e.target;
    // Calculate recency weight (exponential decay)
    const dt = latestTs - (e.ts || 0);
    const recencyWeight = Math.exp(-dt / ENGINE_CONFIG.TRUST_TEMPORAL_DECAY_MS);
    
    // Sending money TO trusted doesn't make you trusted (weight 0.2).
    // Receiving money FROM trusted makes you trusted (weight 1.0).
    const baseS = 0.2, baseT = 1.0;
    adjWeight.get(s).set(t, (adjWeight.get(s).get(t) || 0) + (baseS * recencyWeight)); 
    adjWeight.get(t).set(s, (adjWeight.get(t).get(s) || 0) + (baseT * recencyWeight));
  });
  
  const ALPHA = ENGINE_CONFIG.TRUST_DIFFUSION_ALPHA;
  const ITERATIONS = ENGINE_CONFIG.TRUST_DIFFUSION_ITERATIONS;
  const ATTENUATION = ENGINE_CONFIG.TRUST_HOP_ATTENUATION;
  
  for (let iter = 0; iter < ITERATIONS; iter++) {
    const newTrust = new Map(trust);
    nodes.forEach(node => {
      if (trustedEntities.has(node.id)) return;
      const neighbors = adjWeight.get(node.id);
      if (!neighbors || neighbors.size === 0) return;
      
      let neighborTrustSum = 0;
      let totalWeight = 0;
      neighbors.forEach((weight, neighborId) => {
        // Apply temporal decay / edge quality: here generalized by edge count.
        neighborTrustSum += trust.get(neighborId) * weight;
        totalWeight += weight;
      });
      
      const propagatedTrust = totalWeight > 0 ? (neighborTrustSum / totalWeight) : 0;
      const archetypeBonus = profiles.get(node.id)?.archetypeScore * ENGINE_CONFIG.TRUST_ARCHETYPE_BONUS || 0;
      
      // Anti-Poisoning: Cap trust by distance from source
      const dist = distance.get(node.id);
      const hopCap = dist === Infinity ? 0 : Math.pow(ATTENUATION, dist);
      
      newTrust.set(node.id, Math.min(hopCap, ALPHA * propagatedTrust + archetypeBonus));
    });
    newTrust.forEach((v, k) => trust.set(k, v));
  }
  
  trust.forEach((v, id) => {
    if (profiles.has(id)) profiles.get(id).neighborLegitimacyScore = roundTo(v, 4);
  });
  
  return trust;
}

// ============================================================================
// PHASE 1c: EDGE REPUTATION (Relationship Risk Memory)
// ============================================================================
function computeEdgeReputation(txs) {
  const edgeRep = new Map(); // "u|v" -> { score, motifs, count }
  
  // Track motifs: frequent same-amount transfers between pairs
  const pairTxs = new Map(); // "u|v" -> [txs]
  txs.forEach(t => {
    const key = t.sender < t.receiver ? `${t.sender}|${t.receiver}` : `${t.receiver}|${t.sender}`;
    if (!pairTxs.has(key)) pairTxs.set(key, []);
    pairTxs.get(key).push(t);
  });
  
  pairTxs.forEach((tl, key) => {
    if (tl.length < 3) return;
    
    let risk = 0;
    const motifs = [];
    
    // Motif: Fixed-Amount Recurrence (Structuring indicator)
    const amounts = tl.map(t => t.amount);
    const amountCounts = new Map();
    amounts.forEach(a => amountCounts.set(a, (amountCounts.get(a)||0)+1));
    const maxRepeat = Math.max(...amountCounts.values());
    if (maxRepeat >= 3) {
      risk += 0.4;
      motifs.push("FIXED_AMOUNT_RECURRENCE");
    }
    
    // Motif: Rapid Reciprocity (Wash-trading indicator)
    let rapidSwaps = 0;
    const sorted = tl.sort((a,b)=>a.ts-b.ts);
    for (let i = 1; i < sorted.length; i++) {
       if (sorted[i].sender !== sorted[i-1].sender && sorted[i].ts - sorted[i-1].ts < 3600000) {
         rapidSwaps++;
       }
    }
    if (rapidSwaps >= 2) {
      risk += 0.35;
      motifs.push("RAPID_RECIPROCITY");
    }
    
    if (risk > 0) {
      edgeRep.set(key, { score: Math.min(1.0, risk), motifs, count: tl.length });
    }
  });
  
  return edgeRep;
}

// ============================================================================
// PHASE 2: CONFIDENCE PRODUCERS
// ============================================================================
// Instead of modifying shared Sets, detectors return arrays of {nodeId, conf, details}

// ─────────────────────────────────────────────────────────────────────────────
// RT-001 v2 — Anti-Hallucination Cycle Detection
//
// Root-cause of the "838 accounts in one ring" bug:
//   Old code immediately added every node from every found cycle into a flat
//   per-node Map. In dense graphs, thousands of overlapping 3–25-node cycles
//   each share nodes, so the Map union covered most of the graph.
//
// Fix (three-stage approach):
//   1. DFS collects INDIVIDUAL cycle instances into rawInstances[].
//   2. Deduplication: cycles with the same sorted-node signature → keep best-conf.
//   3. Top-K gate: only the RT001_MAX_CYCLES_REPORT highest-confidence rings
//      are accepted; cycleConfidence is rebuilt from those K rings only.
//
// Result: cycleConfidence is bounded to K*MAX_RING_SIZE nodes, not "whole graph".
// ─────────────────────────────────────────────────────────────────────────────
function detectRT001(nodes, edges) {
  const edgeAdj = new Map(nodes.map(n => [n.id, []]));
  edges.forEach(e => { if (e.amount > 0) edgeAdj.get(e.source).push(e); });
  edgeAdj.forEach(list => list.sort((a, b) => (b.amount - a.amount) || ((a.ts || 0) - (b.ts || 0))));

  const MAX_DEPTH       = ENGINE_CONFIG.RT001_MAX_DEPTH;
  const MAX_RING_SIZE   = ENGINE_CONFIG.RT001_MAX_RING_SIZE   || 12; // hard node-count cap per ring
  const MAX_CYCLES_RPT  = ENGINE_CONFIG.RT001_MAX_CYCLES_REPORT || 20; // top-K gate
  const VARIANCE_THRESHOLD = ENGINE_CONFIG.RT001_AMOUNT_CONSISTENCY;
  const nodeIdx = new Map(nodes.map((n, i) => [n.id, i]));

  const isLargeGraph = nodes.length > 2000 || edges.length > 20000;
  // Reduced from 2500/240 — prevents runaway DFS that discovers too many overlapping cycles
  const maxSteps   = isLargeGraph ? 160 : 1200;
  const maxBranches = isLargeGraph ? 5 : 10;
  const MAX_COLLECT = MAX_CYCLES_RPT * 12; // collect a multiple of K, keep the best K

  const startNodes = isLargeGraph
    ? nodes
        .filter(n => n.inDeg > 0 && n.outDeg > 0)
        .sort((a, b) => (b.deg - a.deg) || (((b.totalIn||0)+(b.totalOut||0)) - ((a.totalIn||0)+(a.totalOut||0))))
        .slice(0, 1200)
    : nodes;

  const rawInstances = []; // {nodes:string[], conf:number, expl:string, edgeIndices:number[]}

  const pathEdges = [];
  const visited = new Set();
  
  function dfs(curr, startNodeId, stepsRef) {
    if (stepsRef.count >= maxSteps) return;
    if (rawInstances.length >= MAX_COLLECT) return;
    if (pathEdges.length >= Math.min(MAX_DEPTH, MAX_RING_SIZE - 1)) return;
    
    stepsRef.count++;
    
    const nbs = edgeAdj.get(curr) || [];
    let branches = 0;
    for (let i = 0; i < nbs.length && branches < maxBranches; i++) {
      const edge = nbs[i];
      const nextNode = edge.target;
      const nIdx = nodeIdx.get(nextNode);
      const sIdx = nodeIdx.get(startNodeId);

      if (nIdx == null || nIdx < sIdx) continue;

      if (pathEdges.length > 0 && edge.ts != null) {
        const last = pathEdges[pathEdges.length - 1];
        if (last.ts != null && edge.ts < last.ts) continue;
      }

      if (nextNode === startNodeId) {
        pathEdges.push(edge);
        
        const loopEdges = pathEdges; 
        const amounts = loopEdges.map(e => e.amount);
        const maxAmt = Math.max(...amounts);
        const minAmt = Math.min(...amounts);
        const amountConsistency = maxAmt > 0 ? minAmt / maxAmt : 0;

        if (amountConsistency >= VARIANCE_THRESHOLD) {
          const ringSize = loopEdges.length;
          if (ringSize <= MAX_RING_SIZE) {
            const depthBonus  = Math.min(0.3, (ringSize - 2) * 0.08);
            const sizePenalty = ringSize > 8  ? Math.min(0.35, Math.log10(ringSize) * 0.30) : 0;

            const t0 = loopEdges[0].ts, tN = loopEdges[ringSize - 1].ts;
            const timeSpan = (t0 != null && tN != null) ? (tN - t0) : null;
            const precise = loopEdges.some(e => e.ts && (e.ts % 86400000 !== 0));

            const temporalBonus = (!precise || timeSpan === null) ? 0
              : timeSpan < 4 * 3_600_000  ? 0.25
              : timeSpan < 24 * 3_600_000 ? 0.10 : 0;

            let temporalDensityBonus = 0;
            if (precise && ringSize >= 3 && t0 != null && tN != null) {
              const gaps = [];
              for (let gi = 1; gi < ringSize; gi++) {
                const ta = loopEdges[gi - 1].ts, tb = loopEdges[gi].ts;
                if (ta != null && tb != null) gaps.push(tb - ta);
              }
              if (gaps.length > 0) {
                const meanGap = gaps.reduce((s, g) => s + g, 0) / gaps.length;
                temporalDensityBonus = meanGap < 300_000  ? 0.20
                  : meanGap < 1_800_000 ? 0.12
                  : meanGap < 7_200_000 ? 0.05 : 0;
              }
            }

            let conf = Math.min(1.0, Math.max(0.10,
              0.5 + (amountConsistency - VARIANCE_THRESHOLD) * 0.5
              + depthBonus + temporalBonus + temporalDensityBonus - sizePenalty
            ));

            const edgeIndices = loopEdges.map(e => e.idx);
            const tight = temporalDensityBonus >= 0.20 ? ' Extremely tight temporal clustering.'
              : temporalDensityBonus >= 0.12 ? ' Tight temporal clustering.' : '';
            let explanation = `Closed temporal ring: ${ringSize} hops, ${Math.round(amountConsistency * 100)}% amount consistency.${tight}${sizePenalty > 0 ? ' Size penalty applied.' : ''}`;

            if (ringSize === 2) {
              if (!precise) {
                conf -= 0.3;
                explanation = `Reciprocal Transfer Loop: ${Math.round(amountConsistency * 100)}% amount consistency. Date-only timestamps limit temporal confidence.`;
              } else {
                explanation = `Reciprocal Transfer Loop: ${Math.round(amountConsistency * 100)}% amount consistency.${tight}`;
              }
            } else if (!precise) {
              explanation += " Date-only timestamps limit temporal confidence.";
            }

            const cycleNodeIds = [...new Set(loopEdges.flatMap(e => [e.source, e.target]))];
            rawInstances.push({ nodes: cycleNodeIds, conf, expl: explanation, edgeIndices });
          }
        }
        
        pathEdges.pop();
        continue;
      }

      if (!visited.has(nextNode)) {
        branches++;
        visited.add(nextNode);
        pathEdges.push(edge);
        
        dfs(nextNode, startNodeId, stepsRef);
        
        pathEdges.pop();
        visited.delete(nextNode);
      }
    }
  }

  for (const startNode of startNodes) {
    if (rawInstances.length >= MAX_COLLECT) break;
    visited.add(startNode.id);
    dfs(startNode.id, startNode.id, { count: 0 });
    visited.delete(startNode.id);
  }

  // ── Stage 2: Deduplication by node-set signature ────────────────────────────
  // Two cycles visiting the exact same accounts → keep highest-confidence one only
  const instBySignature = new Map();
  for (const inst of rawInstances) {
    const sig = [...inst.nodes].sort().join('\x00');
    const ex  = instBySignature.get(sig);
    if (!ex || inst.conf > ex.conf) instBySignature.set(sig, inst);
  }

  // ── Stage 3: Top-K gate ─────────────────────────────────────────────────────
  const topInstances = [...instBySignature.values()]
    .sort((a, b) => b.conf - a.conf)
    .slice(0, MAX_CYCLES_RPT);

  // ── Stage 4: Rebuild cycleConfidence from top-K only ────────────────────────
  // This is the anti-hallucination guarantee: only nodes from K high-quality rings
  // can ever appear in pats.cycles, regardless of how many raw cycles exist.
  const cycleConfidence = new Map();
  topInstances.forEach(inst => {
    inst.nodes.forEach(nodeId => {
      const ex = cycleConfidence.get(nodeId);
      if (!ex || inst.conf > ex.conf) {
        cycleConfidence.set(nodeId, { conf: inst.conf, expl: inst.expl, edgeIndices: inst.edgeIndices });
      }
    });
  });

  return { cycleConfidence, cycleInstances: topInstances };
}

function detectRT002(nodes) {
  const degreesArray = nodes.map(n => n.deg).sort((a,b) => a - b);
  const p95Idx = Math.floor(degreesArray.length * ENGINE_CONFIG.RT002_HUB_PERCENTILE);
  const p95Deg = degreesArray[p95Idx] || 0;
  
  const hubConf = new Map();
  nodes.forEach(node => {
    if (node.deg < ENGINE_CONFIG.RT002_HUB_MIN_DEG) return;
    
    const degScore = p95Deg > 0 ? Math.min(1.0, node.deg / (p95Deg * 2)) : 0;
    const inboundDominance = node.inDeg / Math.max(1, node.deg);
    const rawScore = 0.4 * degScore + 0.3 * inboundDominance + 0.3 * Math.min(1, node.inDeg / 20);
    
    if (rawScore > 0.2) {
      hubConf.set(node.id, { 
        conf: rawScore, 
        expl: `Hub aggregator with ${node.deg} connections (${Math.round(inboundDominance*100)}% inbound).`,
        edgeIndices: []
      });
    }
  });
  
  return hubConf;
}

function detectRT003(txs) {
  const pm = new Map();
  txs.forEach(tx => {
    if (tx.ts == null || isNaN(tx.ts)) return; 
    const k = `${tx.sender}→${tx.receiver}`; 
    if (!pm.has(k)) pm.set(k, []); 
    pm.get(k).push({ t: tx.ts, amount: tx.amount || 0, idx: tx.idx });
  });
  
  const velConf = new Map();
  const velPairs = []; 
  
  pm.forEach((ents, pair) => {
    ents.sort((a, b) => a.t - b.t);
    const windowHits = [];
    
    ENGINE_CONFIG.RT003_WINDOWS.forEach(win => {
      let bestCount = 0; let bestAmounts = []; let bestStart = 0; let bestEnd = 0; let bestIndices = [];
      let j = 0;
      for (let i = 0; i < ents.length; i++) { 
        while (j < ents.length && ents[j].t - ents[i].t <= win.ms) j++; 
        const count = j - i;
        if (count > bestCount) {
          bestCount = count;
          const slice = ents.slice(i, j);
          bestAmounts = slice.map(e => e.amount);
          bestIndices = slice.map(e => e.idx);
          bestStart = i; bestEnd = j - 1;
        }
      }
      if (bestCount >= win.minCount) {
        const maxA = Math.max(...bestAmounts), minA = Math.min(...bestAmounts);
        const isUniform = maxA > 0 && (maxA - minA) / maxA < 0.05;
        const timeSpanMs = ents[bestEnd].t - ents[bestStart].t;
        windowHits.push({ weight: win.weight, count: bestCount, amounts: bestAmounts, isUniform, timeSpanMs, edgeIndices: bestIndices });
      }
    });
    
    if (windowHits.length === 0) return;
    
    const windowScore = Math.min(1.0, windowHits.reduce((s, h) => s + h.weight, 0));
    const bestHit = windowHits.sort((a,b) => b.count - a.count)[0];
    const uniformityBonus = bestHit.isUniform ? 0.3 : 0;
    
    const aggregate = bestHit.amounts.reduce((a,b) => a+b, 0);
    const ctrProximity = aggregate > 800000 && aggregate < 1100000 ? 0.3 : aggregate > 500000 ? 0.1 : 0;
    
    const conf = Math.min(1.0, windowScore * 0.5 + uniformityBonus + ctrProximity);
    const expl = `${bestHit.count} rapid transfers. ${bestHit.isUniform ? 'Amounts are near-identical.' : ''}`;
    
    const [from, to] = pair.split("→");
    const exFrom = velConf.get(from);
    if (!exFrom || conf > exFrom.conf) velConf.set(from, { conf, expl, edgeIndices: bestHit.edgeIndices });
    const exTo = velConf.get(to);
    if (!exTo || conf > exTo.conf) velConf.set(to, { conf, expl, edgeIndices: bestHit.edgeIndices });
    
    velPairs.push({ from, to, count: bestHit.count, amounts: bestHit.amounts, isUniform: bestHit.isUniform, timeSpanMs: bestHit.timeSpanMs || 0 });
  });
  
  return { confMap: velConf, pairs: velPairs };
}

function detectRT004(nodes, edges, profiles, velConf) {
  const collConf = new Map();
  
  const undirectedEdges = new Map(nodes.map(n => [n.id, []]));
  edges.forEach(e => {
    undirectedEdges.get(e.source).push(e);
    undirectedEdges.get(e.target).push(e);
  });
  
  nodes.forEach(hub => {
    const hubProfile = profiles.get(hub.id);
    if (!hubProfile) return;
    
    if (hubProfile.flowBias > -0.3) return; // Must be receiving
    if (hubProfile.probabilities['payroll_disburser'] > 0.5) return;
    
    const isMerchant = hubProfile.probabilities['merchant_collector'] > 0.4 || hubProfile.archetype === 'merchant_collector';
    const isLegit = hubProfile.neighborLegitimacyScore > 0.3;
    if (isMerchant && isLegit) return;
    
    const nbs = undirectedEdges.get(hub.id) || [];
    const validSmurfs = [];
    const inheritedIndices = [];
    
    nbs.forEach(e => {
      const isOutboundFromHub = e.source === hub.id;
      const isInboundToHub = e.target === hub.id;
      const smurfId = isOutboundFromHub ? e.target : e.source;
      
      const vConf = velConf.get(smurfId);
      if (!vConf) return;
      
      const sendsToHub = isInboundToHub;
      const receivesFromHub = isOutboundFromHub;
      
      if (sendsToHub && !receivesFromHub) {
        validSmurfs.push(smurfId);
        if (vConf.edgeIndices) inheritedIndices.push(...vConf.edgeIndices);
      }
    });
    
    const uniqueSmurfs = new Set(validSmurfs);
    if (uniqueSmurfs.size < ENGINE_CONFIG.RT004_MIN_VALID_SMURFS) return;
    
    const smurfScore = Math.min(1.0, uniqueSmurfs.size / 8);
    let conf = Math.min(0.9, smurfScore * 0.6 + 0.1);
    let expl = `Collusion hub receiving from ${uniqueSmurfs.size} velocity-flagged smurfs.`;
    
    if (isMerchant) {
      conf -= 0.3;
      expl = `Merchant-like collector receiving from ${uniqueSmurfs.size} velocity-flagged senders.`;
      if (conf < 0.2) return;
    }
    
    const edgeIndices = [...new Set(inheritedIndices)];

    collConf.set(hub.id, { conf, expl, edgeIndices });
    uniqueSmurfs.forEach(s => collConf.set(s, { conf, expl, edgeIndices }));
  });
  
  return collConf;
}

function detectRT005(nodes, profiles) {
  const ptConf = new Map();
  nodes.forEach(node => {
    const profile = profiles.get(node.id);
    if (!profile) return;
    
    if ((node.totalIn || 0) < 10000 || (node.totalOut || 0) < 10000) return;
    const ratio = Math.min(node.totalIn, node.totalOut) / Math.max(node.totalIn, node.totalOut);
    if (ratio < ENGINE_CONFIG.RT005_PT_RATIO) return;
    
    if (profile.outCpCount > ENGINE_CONFIG.RT005_MAX_OUT_COUNTERPARTIES) return;
    if (profile.probabilities['payroll_disburser'] > 0.4) return;
    
    const windowMs = node.lastDebitTime && node.firstCreditTime ? node.lastDebitTime - node.firstCreditTime : null;
    if (windowMs !== null && windowMs > ENGINE_CONFIG.RT005_MAX_WINDOW_H * 3600000) return;
    
    const ratioScore = (ratio - 0.95) / 0.05;
    const narrowWindowBonus = windowMs !== null && windowMs < 3600000 ? 0.3 : 0;
    const conf = Math.min(1.0, 0.5 + ratioScore * 0.3 + narrowWindowBonus);
    
    ptConf.set(node.id, { conf, expl: `Pass-through conduit (ratio ${Math.round(ratio*100)}%).`, edgeIndices: [] });
  });
  return ptConf;
}

function detectRT006(nodes, profiles, edges) {
  const scatConf = new Map();
  const nodeOutEdges = new Map(nodes.map(n => [n.id, []]));
  edges.forEach(e => {
    nodeOutEdges.get(e.source).push(e);
  });

  nodes.forEach(node => {
    const profile = profiles.get(node.id);
    
    if ((node.maxSingleInflow || 0) < ENGINE_CONFIG.RT006_SCATTER_LUMP) return;
    if ((node.outDistinct || 0) < ENGINE_CONFIG.RT006_SCATTER_FANOUT) return;
    if ((node.totalOut || 0) < ENGINE_CONFIG.RT006_SCATTER_RATIO * node.maxSingleInflow) return;
    
    if (profile && !profile.scatterIsRecent) return;
    if (profile?.probabilities['payroll_disburser'] > 0.4) return;
    if (profile?.probabilities['sacco_cooperative'] > 0.4) return;
    
    const noveltyRate = profile ? profile.newRecipientRate : 1.0;
    if (noveltyRate < 0.65) return;
    
    const confidencePenalty = profile && profile.amountCV < 0.2 ? 0.1 : 0;
    const timingBonus = profile?.scatterIsRecent ? 0.35 : 0;
    const fanoutScore = Math.min(0.4, (node.outDistinct - ENGINE_CONFIG.RT006_SCATTER_FANOUT) / 30);
    const conf = Math.max(0, Math.min(1.0, 0.25 + timingBonus + fanoutScore - confidencePenalty));
    
    const edgeIndices = (nodeOutEdges.get(node.id) || []).map(e => e.idx);
    scatConf.set(node.id, { conf, expl: `ATO Scatter: KES ${(node.maxSingleInflow/1000).toFixed(0)}K lump sum dispersed to ${node.outDistinct} distinct endpoints.`, edgeIndices });
  });
  return scatConf;
}

function detectRT007(nodes, edges, profiles, trustedEntities) {
  const commConf = new Map();
  const commMeta = []; // Capture community-level metadata for insight generation
  const nodeById = new Map(nodes.map(n => [n.id, n]));
  const degrees = new Map();
  nodes.forEach(n => degrees.set(n.id, 0));
  const undirAdj = new Map(nodes.map(n => [n.id, []]));
  const outTargets = new Map(nodes.map(n => [n.id, []]));
  const isLargeGraph = nodes.length > 2000 || edges.length > 20000;
  
  let m2 = 0;
  edges.forEach(e => {
    if (trustedEntities.has(e.source) || trustedEntities.has(e.target)) return;
    undirAdj.get(e.source).push(e.target);
    undirAdj.get(e.target).push(e.source);
    outTargets.get(e.source).push(e.target);
    degrees.set(e.source, degrees.get(e.source) + 1);
    degrees.set(e.target, degrees.get(e.target) + 1);
    m2 += 2;
  });
  
  const comms = new Map();
  const commTot = new Map();
  nodes.forEach(n => { comms.set(n.id, n.id); commTot.set(n.id, degrees.get(n.id)); });

  if (m2 > 0) {
    let improved = true;
    let iter = 0;
    const maxIterations = isLargeGraph ? 2 : 7;
    const shuffled = [...nodes].sort((a, b) => (b.deg - a.deg) || a.id.localeCompare(b.id));
    while(improved && iter < maxIterations) {
      improved = false;
      iter++;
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
          if (netDelta > bestDelta) { bestDelta = netDelta; bestComm = c; }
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
  
  commGroups.forEach((comm) => {
    if (comm.size >= ENGINE_CONFIG.RT007_COMM_MIN_SIZE && comm.size <= ENGINE_CONFIG.RT007_COMM_MAX_SIZE) {
      let internalEdges = 0;
      comm.forEach(u => {
        const uniqueNeighbors = new Set(undirAdj.get(u) || []);
        uniqueNeighbors.forEach(v => { if (comm.has(v) && u < v) internalEdges++; });
      });
      const possibleEdges = (comm.size * (comm.size - 1)) / 2;
      const density = Math.min(1.0, internalEdges / possibleEdges);
      const isMesh = internalEdges >= comm.size * 1.25;
      
      if (density >= ENGINE_CONFIG.RT007_MIN_DENSITY && isMesh) {
        // Evaluate community
        const communityNodes = [...comm].map(id => nodeById.get(id)).filter(Boolean);
        const avgVolPerMember = communityNodes.reduce((s, n) => s + (n.totalIn||0) + (n.totalOut||0), 0) / communityNodes.length;
        if (avgVolPerMember < ENGINE_CONFIG.RT007_MIN_AVG_VOLUME_PER_MEMBER) return;
        
        const communityProfiles = [...comm].map(id => profiles.get(id)).filter(Boolean);
        const avgEarlyMorning = communityProfiles.reduce((s, p) => s + p.earlyMorningFraction, 0) / Math.max(1, communityProfiles.length);
        const nighttimeBonus = avgEarlyMorning > 0.25 ? 0.2 : 0;
        
        const avgLegitimacy = communityProfiles.reduce((s, p) => s + p.neighborLegitimacyScore, 0) / Math.max(1, communityProfiles.length);
        const isolationScore = avgLegitimacy < 0.1 ? 0.25 : 0;
        
        // Community External Entropy
        const destCounts = new Map();
        let extTotal = 0;
        comm.forEach(u => {
          (outTargets.get(u) || []).forEach(d => {
            if (comm.has(d)) return;
            destCounts.set(d, (destCounts.get(d)||0)+1);
            extTotal++;
          });
        });
        const extEntropy = extTotal > 0 ? [...destCounts.values()].reduce((H, c) => {
          const p = c/extTotal; return H - p * Math.log2(p);
        }, 0) : 0;
        
        const entropyBonus = extEntropy < 1.2 ? 0.2 : 0; // Low entropy = funnel
        
        let conf = density * 0.5 + nighttimeBonus + isolationScore + entropyBonus;
        if (avgLegitimacy > 0.5) conf = density * 0.3; // embedded in legit ecosystem
        conf = Math.min(1.0, conf);
        
        if (conf > 0.2) {
          const densityScore = Math.round(density * 100);
          const expl = `Dense community (${comm.size} members, ${densityScore}% density) with ${extEntropy < 1.2 ? 'low external connectivity (funnel)' : 'moderate isolation'}.`;
          comm.forEach(u => commConf.set(u, { conf, expl, edgeIndices: [] }));
          // Capture community-level metadata for insight generation
          commMeta.push({ nodes: [...comm], densityScore, size: comm.size, conf });
        }
      }
    }
  });
  
  return { confMap: commConf, communities: commMeta };
}

function detectRT008(txs, trustedEntities) {
  const pairTxMap = new Map();
  txs.forEach(t => {
      if(!t.ts || t.amount <= 0) return;
      if(trustedEntities.has(t.sender) || trustedEntities.has(t.receiver)) return;
      const k = `${t.sender}|${t.receiver}`;
      if(!pairTxMap.has(k)) pairTxMap.set(k, []);
      pairTxMap.get(k).push(t);
  });
  
  const aggConf = new Map();
  const rt008PairsMeta = []; // Capture pair metadata for insight generation
  
  pairTxMap.forEach((txList, pairKey) => {
    txList.sort((a,b) => a.ts - b.ts);
    let left = 0;
    let windowVol = 0;
    
    for (let right = 0; right < txList.length; right++) {
      windowVol += txList[right].amount;
      const rightT = txList[right].ts;
      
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
      if (count >= ENGINE_CONFIG.RT008_MIN_COUNT && windowVol >= ENGINE_CONFIG.RT008_30_DAY_MIN_VOL && windowVol <= ENGINE_CONFIG.RT008_30_DAY_MAX_VOL) {
        
        const subWindowAmounts = txList.slice(left, right+1).map(x => x.amount);
        const subThresholdAmounts = subWindowAmounts.filter(a => a < ENGINE_CONFIG.RT008_MAX_INDIVIDUAL_AMOUNT);
        if (subThresholdAmounts.length / subWindowAmounts.length < ENGINE_CONFIG.RT008_MIN_SUB_THRESHOLD_FRACTION) continue;
        
        const nearThresholdCount = subThresholdAmounts.filter(a => a > 700000).length;
        const nearThresholdRate = nearThresholdCount / count;
        
        const hasRoundAmounts = subWindowAmounts.some(a => a % 10000 === 0);
        const hasBursting = count >= 5 && (txList[right].ts - txList[left].ts < 86400000);
        
        if (nearThresholdRate < 0.5 && !(hasBursting && hasRoundAmounts)) continue; 
        
        const clusteringScore = nearThresholdRate * 0.5;
        
        const maxA = Math.max(...subThresholdAmounts), minA = Math.min(...subThresholdAmounts);
        const regularityScore = maxA > 0 && (maxA - minA) / maxA < 0.15 ? 0.3 : 0;
        
        const conf = Math.min(1.0, 0.3 + clusteringScore + regularityScore);
        const expl = `Sub-threshold aggregate structuring of KES ${(windowVol/1000).toFixed(0)}K across ${count} transactions.`;
        const edgeIndices = txList.slice(left, right+1).map(x => x.idx);
        
        const [s, r] = pairKey.split("|");
        const exS = aggConf.get(s);
        if (!exS || conf > exS.conf) aggConf.set(s, { conf, expl, edgeIndices });
        const exR = aggConf.get(r);
        if (!exR || conf > exR.conf) aggConf.set(r, { conf, expl, edgeIndices });
        rt008PairsMeta.push({ from: s, to: r, volume: windowVol, count });
      }
    }
  });
  
  return { confMap: aggConf, pairs: rt008PairsMeta };
}

function detectRT009(nodes, edges, cycleNodes) {
  // Temporal Cascade (Incomplete Layering Chain)
  // cycleNodes: Set of node IDs already flagged by RT-001 — excluded to prevent
  // double-counting the same structural evidence (every cycle is also a cascade).
  const cascadeConf = new Map();
  const edgeAdj = new Map(nodes.map(n => [n.id, []]));
  edges.forEach(e => { if (e.amount > 0 && e.ts != null) edgeAdj.get(e.source).push(e); });
  edgeAdj.forEach(list => list.sort((a, b) => (b.amount - a.amount) || (a.ts - b.ts)));
  const isLargeGraph = nodes.length > 2000 || edges.length > 20000;
  const MAX_STEPS_PER_START = isLargeGraph ? 160 : 600;
  const MAX_BRANCHES_PER_NODE = isLargeGraph ? 4 : 8;
  const startNodes = isLargeGraph
    ? nodes
        .filter(n => n.outDeg > 0)
        .sort((a, b) => (b.deg - a.deg) || (((b.totalIn || 0) + (b.totalOut || 0)) - ((a.totalIn || 0) + (a.totalOut || 0))))
        .slice(0, 1000)
    : nodes;
  
  const pathEdges = [];
  const visited = new Set();

  function dfs(curr, stepsRef) {
    if (stepsRef.count >= MAX_STEPS_PER_START) return;
    stepsRef.count++;

    if (pathEdges.length >= 3) {
      const timeSpan = pathEdges[pathEdges.length-1].ts - pathEdges[0].ts;
      if (timeSpan < ENGINE_CONFIG.RT009_MAX_DELAY_MS) {
        const amounts = pathEdges.map(e => e.amount);
        const maxAmt = Math.max(...amounts);
        const minAmt = Math.min(...amounts);
        const consistency = maxAmt > 0 ? minAmt / maxAmt : 0;
        
        const precise = pathEdges.some(e => e.ts && (e.ts % 86400000 !== 0));
        if (precise) {
          const conf = Math.min(1.0, 0.4 + (pathEdges.length * 0.1) + (consistency > 0.8 ? 0.3 : 0));
          const edgeIndices = pathEdges.map(e => e.idx);
          const expl = `Temporal Layering Cascade: ${pathEdges.length} hops with ${Math.round(consistency*100)}% volume preservation.`;
          
          pathEdges.forEach(e => {
            if (cycleNodes && (cycleNodes.has(e.source) || cycleNodes.has(e.target))) return;
            const cS = cascadeConf.get(e.source);
            if (!cS || conf > cS.conf) cascadeConf.set(e.source, { conf, expl, edgeIndices });
            const cT = cascadeConf.get(e.target);
            if (!cT || conf > cT.conf) cascadeConf.set(e.target, { conf, expl, edgeIndices });
          });
        }
      }
    }
    
    if (pathEdges.length >= ENGINE_CONFIG.RT009_MAX_HOPS) return;

    const nbs = edgeAdj.get(curr) || [];
    let branches = 0;
    for (let i = 0; i < nbs.length && branches < MAX_BRANCHES_PER_NODE; i++) {
      const edge = nbs[i];
      const nextNode = edge.target;
      if (pathEdges.length > 0 && edge.ts < pathEdges[pathEdges.length - 1].ts) continue;
      
      if (!visited.has(nextNode)) {
        branches++;
        visited.add(nextNode);
        pathEdges.push(edge);
        
        dfs(nextNode, stepsRef);
        
        pathEdges.pop();
        visited.delete(nextNode);
      }
    }
  }
  
  startNodes.forEach(startNode => {
    if (cycleNodes && cycleNodes.has(startNode.id)) return;
    visited.add(startNode.id);
    dfs(startNode.id, { count: 0 });
    visited.delete(startNode.id);
  });
  return cascadeConf;
}

// ─────────────────────────────────────────────────────────────────────────────
// RT-010 — Betweenness Centrality: Bridge / Coordinator Node Detection
//
// Catches the "mastermind" node that sits BETWEEN transaction clusters and routes
// funds without having high degree or appearing in an explicit ring. Classic
// coordinator profile: degree 3-8, but controls information / money flow between
// otherwise disconnected sub-networks.
//
// Algorithm: Brandes (2001) — O(V·E) exact on small graphs; stratified-sample
// approximation (200 sources) on large ones. Source selection skews toward
// high-degree nodes (more likely to lie on short paths) plus a uniform spread.
//
// Called AFTER the synthesis loop so we can exclude nodes already caught by
// RT001–RT009, keeping RT010 as a gap-filler, not a double-counter.
// ─────────────────────────────────────────────────────────────────────────────
function detectRT010(nodes, edges, trustedEntities, existingFlaggedNodes) {
  const N = nodes.length;
  if (N < 15) return new Map();

  const nodeIdx = new Map(nodes.map((n, i) => [n.id, i]));
  
  const adjArrays = Array.from({ length: N }, () => []);
  edges.forEach(e => {
    if (e.amount > 0) {
      const u = nodeIdx.get(e.source);
      const v = nodeIdx.get(e.target);
      if (u !== undefined && v !== undefined) {
        adjArrays[u].push(v);
        adjArrays[v].push(u);
      }
    }
  });

  const bcArr = new Float64Array(N);

  const brandes = (srcIdx) => {
    const stack = [];
    const pred = Array.from({ length: N }, () => []);
    const sigma = new Float64Array(N);
    const dist = new Int32Array(N).fill(-1);
    
    sigma[srcIdx] = 1;
    dist[srcIdx] = 0;
    const queue = [srcIdx];
    let qi = 0;
    
    while (qi < queue.length) {
      const v = queue[qi++];
      stack.push(v);
      for (const w of adjArrays[v]) {
        if (dist[w] < 0) {
          queue.push(w);
          dist[w] = dist[v] + 1;
        }
        if (dist[w] === dist[v] + 1) {
          sigma[w] += sigma[v];
          pred[w].push(v);
        }
      }
    }
    
    const delta = new Float64Array(N);
    while (stack.length > 0) {
      const w = stack.pop();
      for (const v of pred[w]) {
        delta[v] += (sigma[v] / sigma[w]) * (1 + delta[w]);
      }
      if (w !== srcIdx) bcArr[w] += delta[w];
    }
  };

  const isLarge = N > 600;
  if (isLarge) {
    const sorted = [...nodes].sort((a, b) => b.deg - a.deg);
    const sampleSize = Math.min(ENGINE_CONFIG.RT010_BC_SAMPLE, N);
    const topN   = Math.floor(sampleSize * 0.6);
    const restN  = sampleSize - topN;
    const step   = Math.max(1, Math.floor((sorted.length - topN) / restN));
    const sources = new Set([
      ...sorted.slice(0, topN).map(nd => nodeIdx.get(nd.id)),
      ...sorted.slice(topN).filter((_, i) => i % step === 0).slice(0, restN).map(nd => nodeIdx.get(nd.id))
    ]);
    sources.forEach(srcIdx => { if (srcIdx !== undefined) brandes(srcIdx); });
  } else {
    for (let i = 0; i < N; i++) brandes(i);
  }

  const norm = N > 2 ? 2 / ((N - 1) * (N - 2)) : 1;
  const bcMap = new Map();
  for (let i = 0; i < N; i++) {
    bcMap.set(nodes[i].id, roundTo(bcArr[i] * norm, 6));
  }

  const bcSorted = [...bcMap.values()].sort((a, b) => b - a);
  const maxBc = bcSorted[0] || 0;
  const topFraction = 1 - ENGINE_CONFIG.RT010_BC_PERCENTILE;
  const cutoffIdx   = Math.max(0, Math.ceil(bcSorted.length * topFraction) - 1);
  const thresh      = Math.max(bcSorted[cutoffIdx] || 0, ENGINE_CONFIG.RT010_BC_MIN_SCORE);

  if (thresh <= ENGINE_CONFIG.RT010_BC_MIN_SCORE && maxBc < ENGINE_CONFIG.RT010_BC_MIN_SCORE) return new Map();

  const result = new Map();
  bcMap.forEach((score, nodeId) => {
    if (score < thresh) return;
    if (trustedEntities.has(nodeId)) return;
    if (existingFlaggedNodes.has(nodeId)) return;
    
    const conf = maxBc > 0 ? roundTo(Math.min(1.0, score / maxBc), 4) : 0;
    if (conf < 0.25) return;

    result.set(nodeId, {
      conf,
      score,
      expl: `Top ${Math.round((1 - ENGINE_CONFIG.RT010_BC_PERCENTILE) * 100)}% betweenness centrality (score: ${score.toFixed(4)}). Acts as a structural bridge between transaction clusters — consistent with coordinator or relay-node role in layering operations.`,
      edgeIndices: []
    });
  });
  return result;
}

// ============================================================================
// PHASE 3: SUPPRESSION & CORROBORATION (BAYESIAN-INSPIRED)
// ============================================================================

const ARCHETYPE_SUPPRESSION = {
  // rt010 values: how much betweenness centrality matters per archetype.
  // Payroll/SACCO/agent/merchant accounts are structurally central by design → heavy suppression.
  // Individual consumers should never have high betweenness → no suppression.
  payroll_disburser: { rt001: 0.7, rt002: 0.15, rt003: 0.10, rt004: 0.05, rt005: 0.20, rt006: 0.10, rt007: 0.40, rt008: 0.20, rt009: 0.3,  rt010: 0.20 },
  mobile_agent:      { rt001: 0.8, rt002: 0.20, rt003: 0.15, rt004: 0.25, rt005: 0.15, rt006: 0.50, rt007: 0.60, rt008: 0.40, rt009: 0.5,  rt010: 0.35 },
  merchant_collector:{ rt001: 0.8, rt002: 0.15, rt003: 0.60, rt004: 0.70, rt005: 0.60, rt006: 0.50, rt007: 0.50, rt008: 0.40, rt009: 0.6,  rt010: 0.45 },
  sacco_cooperative: { rt001: 0.6, rt002: 0.10, rt003: 0.20, rt004: 0.30, rt005: 0.20, rt006: 0.15, rt007: 0.25, rt008: 0.15, rt009: 0.3,  rt010: 0.20 },
  individual_consumer:{rt001: 1.0, rt002: 0.80, rt003: 0.70, rt004: 0.80, rt005: 0.50, rt006: 0.40, rt007: 0.80, rt008: 0.70, rt009: 0.8,  rt010: 1.00 },
  pass_through_legit:{ rt001: 0.8, rt002: 0.80, rt003: 0.80, rt004: 0.80, rt005: 0.80, rt006: 0.80, rt007: 0.80, rt008: 0.80, rt009: 0.8,  rt010: 0.70 },
  school_fee_collector: { rt001: 0.9, rt002: 0.20, rt003: 0.70, rt004: 0.80, rt005: 0.60, rt006: 0.30, rt007: 0.50, rt008: 0.50, rt009: 0.7, rt010: 0.30 },
  loan_disburser:    { rt001: 0.8, rt002: 0.20, rt003: 0.30, rt004: 0.40, rt005: 0.30, rt006: 0.20, rt007: 0.60, rt008: 0.40, rt009: 0.5, rt010: 0.30 },
  bill_payment_aggregator: { rt001: 0.8, rt002: 0.15, rt003: 0.50, rt004: 0.60, rt005: 0.40, rt006: 0.30, rt007: 0.50, rt008: 0.40, rt009: 0.6, rt010: 0.40 },
  ngo_disburser:     { rt001: 0.8, rt002: 0.25, rt003: 0.40, rt004: 0.50, rt005: 0.40, rt006: 0.30, rt007: 0.60, rt008: 0.40, rt009: 0.5, rt010: 0.40 },
  landlord_collector:{ rt001: 0.9, rt002: 0.30, rt003: 0.60, rt004: 0.70, rt005: 0.60, rt006: 0.40, rt007: 0.70, rt008: 0.60, rt009: 0.7, rt010: 0.50 },
  government_disburser: { rt001: 0.7, rt002: 0.10, rt003: 0.15, rt004: 0.20, rt005: 0.20, rt006: 0.10, rt007: 0.30, rt008: 0.20, rt009: 0.2, rt010: 0.10 },
  unknown:           { rt001: 1.0, rt002: 1.0,  rt003: 0.85, rt004: 0.85, rt005: 0.85, rt006: 1.0,  rt007: 1.0,  rt008: 0.85, rt009: 1.0,  rt010: 1.00 }
};

function applySuppression(nodeId, rawScores, profiles, trustedEntities) {
  const profile = profiles.get(nodeId);
  if (!profile) return { adjusted: rawScores, details: [] };
  
  if (trustedEntities.has(nodeId)) {
      // Complete immunity for hubs and passthrough if explicitly trusted
      const trustedAdjusted = { ...rawScores };
      if (trustedAdjusted.rt002) trustedAdjusted.rt002.conf = 0;
      if (trustedAdjusted.rt005) trustedAdjusted.rt005.conf = 0;
      return { adjusted: trustedAdjusted, details: [{ reason: "Trusted Entity explicitly whitelisted", effect: "Silenced RT-002, RT-005" }] };
  }

  const adjusted = {};
  const details = [];

  // Probabilistic blending: Calculate expected suppression factor based on all archetype probabilities
  const expectedSuppression = { rt001: 0, rt002: 0, rt003: 0, rt004: 0, rt005: 0, rt006: 0, rt007: 0, rt008: 0, rt009: 0, rt010: 0 };
  let weightSum = 0;
  
  Object.entries(profile.probabilities).forEach(([arch, prob]) => {
    if (prob > 0) {
      weightSum += prob;
      const suppFactors = ARCHETYPE_SUPPRESSION[arch] || ARCHETYPE_SUPPRESSION.unknown;
      Object.keys(expectedSuppression).forEach(rule => {
        expectedSuppression[rule] += (suppFactors[rule] || 1.0) * prob;
      });
    }
  });

  if (weightSum > 0) {
    Object.keys(expectedSuppression).forEach(rule => {
        expectedSuppression[rule] /= weightSum;
    });
  } else {
      Object.keys(expectedSuppression).forEach(rule => expectedSuppression[rule] = 1.0);
  }
  
  // Unknown Archetype Data Quality penalty
  if (profile.archetype === 'unknown' && profile.dataQuality < 0.5) {
      Object.keys(expectedSuppression).forEach(rule => {
          expectedSuppression[rule] *= Math.max(0.6, 1.0 - (0.5 - profile.dataQuality)); // Reduces conf for unknown with poor data
      });
  }

  // Neighborhood Legitimacy Suppression
  const legitimacy = profile.neighborLegitimacyScore || 0;
  const LEGIT_SUPP_RULES = { rt002: 0.7, rt005: 0.5, rt007: 0.6, rt008: 0.3, rt001: 0.1, rt006: 0.2, rt009: 0.1, rt010: 0.5 };

  // Explicit High-Trust Hub Suppression (RT-002 Noise Reduction v2)
  const isTrustedHubArchetype = ['mobile_agent', 'merchant_collector', 'sacco_cooperative', 'payroll_disburser', 'government_disburser', 'school_fee_collector'].includes(profile.archetype);
  const strongLegitHubSuppression = (isTrustedHubArchetype && legitimacy > 0.4);
  const extremeLegitHubSuppression = (legitimacy > 0.6 && profile.archetype !== 'unknown');

  Object.entries(rawScores).forEach(([rule, scoreObj]) => {
    let archFactor = expectedSuppression[rule] || 1.0;
    
    // Hard suppression for verified hubs or extremely high legitimacy entities
    if (rule === 'rt002' && (strongLegitHubSuppression || extremeLegitHubSuppression)) archFactor = 0;

    const legitFactor = LEGIT_SUPP_RULES[rule] || 0;
    const neighSupp = legitimacy * legitFactor;
    
    // Combine probabilistic archetype suppression and neighborhood suppression
    const effectiveMult = archFactor * (1 - neighSupp);
    const newConf = scoreObj.conf * effectiveMult;
    
    adjusted[rule] = { ...scoreObj, conf: newConf };
    
    if (scoreObj.conf > 0.4 && newConf < 0.25) {
      details.push({
        rule: rule.toUpperCase(),
        rawScore: roundTo(scoreObj.conf, 2),
        adjustedScore: roundTo(newConf, 2),
        reason: (extremeLegitHubSuppression && rule === 'rt002')
          ? `Suppressed RT-002: entity has exceptionally high network trust (${Math.round(legitimacy*100)}%) and a legitimate behavioral profile.`
          : strongLegitHubSuppression && rule === 'rt002' 
          ? `Suppressed RT-002: behavior is typical for a high-trust ${profile.archetype.replace('_',' ')}.`
          : `Suppressed ${rule.toUpperCase()} due to behavioral blend or neighborhood trust.`
      });
    }
  });
  
  return { adjusted, details };
}

// CORROBORATION MATRIX — All pair keys MUST be in alphabetical order
// because triggeredRules is .sort()ed before lookup. Previous keys like
// 'rt006|rt001' were unreachable (lookup always tried 'rt001|rt006' first).
// This fix restores RT-006+RT-001 (score 2.5, the highest pair weight).
const CORROBORATION_MATRIX = {
  'rt001|rt003': 1.8, 'rt001|rt004': 2.1, 'rt001|rt005': 2.0, 'rt001|rt006': 2.5,
  'rt001|rt007': 2.2, 'rt001|rt008': 1.9, 'rt001|rt009': 1.5,
  'rt005|rt008': 1.6, 'rt005|rt009': 1.9, 'rt006|rt007': 1.7,
  'rt007|rt009': 1.8,
  
  'rt002|rt003': 0.7, 'rt002|rt005': 0.6, 'rt002|rt006': 0.7, 'rt002|rt007': 0.7,
  'rt003|rt004': 0.5, 'rt003|rt008': 0.85,
  
  'rt001': 1.0, 'rt002': 0.7, 'rt003': 0.6, 'rt004': 0.85, 'rt005': 0.65, 
  'rt006': 0.80, 'rt007': 0.60, 'rt008': 0.55, 'rt009': 0.75
};

function computeCorroborationScore(nodeId, adjustedScores) {
  const THRESHOLD = ENGINE_CONFIG.CONFIDENCE_TRIGGER_THRESHOLD;
  const triggeredRules = Object.entries(adjustedScores)
    .filter(([, scoreObj]) => scoreObj.conf >= THRESHOLD)
    .map(([rule]) => rule)
    .sort();
  
  if (triggeredRules.length === 0) return { score: 0, triggeredRules: [], explanation: "No structural anomalies survived context suppression." };
  if (triggeredRules.length === 1) {
    return { 
        score: CORROBORATION_MATRIX[triggeredRules[0]] || 0.5, 
        triggeredRules, 
        explanation: `Single uncorroborated signal (${triggeredRules[0].toUpperCase()}).` 
    };
  }
  
  let bestPairScore = -Infinity;
  let bestPair = [triggeredRules[0], triggeredRules[1]];
  for (let i = 0; i < triggeredRules.length; i++) {
    for (let j = i+1; j < triggeredRules.length; j++) {
      const pairKey   = `${triggeredRules[i]}|${triggeredRules[j]}`;
      const reverseKey = `${triggeredRules[j]}|${triggeredRules[i]}`;
      let pairScore = CORROBORATION_MATRIX[pairKey] ?? CORROBORATION_MATRIX[reverseKey] ?? 1.0;

      // Dependent-detector evidence-overlap discount.
      // When two rules share the same underlying edges (e.g. RT003 feeds RT004,
      // RT001 seeds RT009), they are NOT independent witnesses — counting them
      // as full corroboration inflates certainty by 15-25%.
      // Discount proportionally to the Jaccard edge-index overlap.
      const edgesA = adjustedScores[triggeredRules[i]]?.edgeIndices || [];
      const edgesB = adjustedScores[triggeredRules[j]]?.edgeIndices || [];
      if (edgesA.length > 0 && edgesB.length > 0) {
        const setA = new Set(edgesA);
        const shared = edgesB.filter(e => setA.has(e)).length;
        const overlap = shared / Math.min(edgesA.length, edgesB.length);
        if (overlap > 0.3) pairScore *= (1 - overlap * 0.5); // max 50% discount at 100% overlap
      }

      if (pairScore > bestPairScore) { bestPairScore = pairScore; bestPair = [triggeredRules[i], triggeredRules[j]]; }
    }
  }
  
  const additionalBonus = Math.min(0.3, (triggeredRules.length - 2) * 0.1);
  const finalScore = Math.min(2.5, bestPairScore + additionalBonus);
  
  const expl = bestPairScore >= 1.5
    ? `Strong corroboration: ${bestPair[0].toUpperCase()} and ${bestPair[1].toUpperCase()} independently confirm suspicious intent.`
    : bestPairScore < 1.0
      ? `Weak corroboration: ${bestPair[0].toUpperCase()} and ${bestPair[1].toUpperCase()} frequently co-occur in legitimate operations (suppressed).`
      : `Multiple distinct anomalies detected.`;
  
  return { score: finalScore, triggeredRules, explanation: expl };
}

// ============================================================================
// PHASE 4: HIERARCHICAL ESCALATION
// ============================================================================

function computeFinalCertainty(nodeId, adjustedScores, corroboration, profiles, zScores, edgeRepRisk) {
  const profile = profiles.get(nodeId);
  const { score: corrScore, triggeredRules, explanation: corrExpl } = corroboration;
  
  if (triggeredRules.length === 0 && !zScores.has(nodeId) && edgeRepRisk === 0) return { severity: "CLEAN" };

  const rawRuleScores = triggeredRules.map(r => adjustedScores[r].conf);
  const maxRuleScore = rawRuleScores.length > 0 ? Math.max(...rawRuleScores) : 0;
  
  let certainty = maxRuleScore * corrScore;
  
  const nodeZ = zScores.get(nodeId) || 0;
  const hasZEscalation = nodeZ >= ENGINE_CONFIG.STAT_ESCALATION_Z;
  const hasZAnomaly = nodeZ >= ENGINE_CONFIG.STAT_Z_THRESHOLD;
  
  if (hasZEscalation && certainty > 0.3) certainty = Math.min(1.0, certainty * 1.25);
  else if (hasZAnomaly && certainty > 0.3) certainty = Math.min(1.0, certainty * 1.10);
  
  if (profile?.earlyMorningFraction > 0.3 && certainty > 0.2) certainty *= 1.15;
  
  const isIsolated = (profile?.neighborLegitimacyScore || 0) < 0.05;
  const isUnknownArchetype = profile?.archetype === 'unknown';
  if (isIsolated && isUnknownArchetype && certainty > 0.2) certainty *= 1.10;
  
  if (profile?.isTemporalMutant && certainty > 0.3) {
    certainty = Math.min(1.0, certainty * 1.30); // 30% bonus for behavioral drift
  }
  
  if (profile?.archetype === 'pass_through_legit' && certainty < 0.6) {
    certainty *= 0.8; // Dampen low-signal alerts for likely benign pass-throughs
  }

  // Edge Reputation Bonus: If this node is part of a high-risk relationship
  if (edgeRepRisk > 0 && certainty > 0.2) certainty = Math.min(1.0, certainty * (1 + edgeRepRisk * 0.5));
  
  let severity = "CLEAN";
  let escalationPath = [];
  
  if (certainty >= 0.80 && (triggeredRules.includes('rt001') || edgeRepRisk > 0.5) && triggeredRules.length >= 2) {
    severity = 'CRITICAL'; escalationPath = ['ring-or-motif', 'multi-corroboration', 'statistical-anomaly'];
  } else if (certainty >= 0.75 && triggeredRules.some(r => ['rt001','rt006', 'rt009'].includes(r)) && triggeredRules.length >= 2) {
    severity = 'CRITICAL'; escalationPath = ['primary-fraud-pattern', 'corroborated'];
  } else if (certainty >= 0.65 && corrScore >= 1.8) {
    severity = 'HIGH'; escalationPath = ['strong-corroboration'];
  } else if (certainty >= 0.50 && triggeredRules.some(r => ['rt004','rt007'].includes(r))) {
    severity = 'COLLUSION'; escalationPath = ['collusion-or-network-detected'];
  } else if (certainty >= 0.45 && triggeredRules.length >= 2) {
    severity = 'MEDIUM'; escalationPath = ['weak-multi-signal'];
  } else if (certainty >= 0.30 && triggeredRules.length >= 1) {
    severity = 'LOW'; escalationPath = ['single-weak-signal'];
  }
  
  if (triggeredRules.length === 1 && maxRuleScore < 0.5 && severity !== 'CLEAN' && edgeRepRisk < 0.4) {
    severity = 'MONITORING';
  }
  
  if (severity === 'CLEAN' && hasZAnomaly) {
      severity = 'LOW';
      escalationPath = ['pure-statistical-anomaly'];
  }

  const sortedRules = triggeredRules.sort((a,b) => adjustedScores[b].conf - adjustedScores[a].conf);
  const dominantRule = sortedRules[0] || (hasZAnomaly ? "STAT" : "NONE");

  return {
    certainty: roundTo(certainty, 3),
    severity,
    escalationPath,
    triggeredRules,
    dominantRule,
    corroborationExplanation: corrExpl,
    sortedRules
  };
}

// ============================================================================
// MAIN PIPELINE
// ============================================================================

function buildEdgeRiskByNode(edges, edgeRep) {
  const byNode = new Map();
  const addRisk = (nodeId, rep) => {
    if (!rep) return;
    const current = byNode.get(nodeId);
    if (!current || rep.score > current.risk) {
      byNode.set(nodeId, { risk: rep.score, motifs: [...rep.motifs] });
    } else if (rep.score === current.risk) {
      current.motifs.push(...rep.motifs);
    }
  };

  edges.forEach(e => {
    const key = e.source < e.target ? `${e.source}|${e.target}` : `${e.target}|${e.source}`;
    const rep = edgeRep.get(key);
    if (!rep) return;
    addRisk(e.source, rep);
    addRisk(e.target, rep);
  });

  return byNode;
}

function detectPatterns(txs, nodes, edges, trustedEntities = new Set(), emitProgress = () => {}) {
  const hasPreciseTime = txs.some(tx => {
    if (!tx.ts) return false;
    const d = new Date(tx.ts);
    return d.getUTCHours() !== 0 || d.getUTCMinutes() !== 0 || d.getUTCSeconds() !== 0;
  });

  // Phase 0 & 1
  emitProgress("Profiling entities");
  const profiles = buildEntityProfiles(nodes, txs);
  emitProgress("Diffusing trust scores");
  computeTrustDiffusion(nodes, edges, txs, trustedEntities, profiles);

  // Z-Scores (Peer-group normalized)
  emitProgress("Calibrating peer baselines");
  const zScores = new Map();
  const nodeById = new Map(nodes.map(n => [n.id, n]));
  const peerGroups = new Map();
  let hasSufficientVariance = false; // Track whether ANY peer group had meaningful variance
  profiles.forEach((profile, nodeId) => {
    const key = profile.archetype;
    if (!peerGroups.has(key)) peerGroups.set(key, []);
    peerGroups.get(key).push(nodeId);
  });
  
  peerGroups.forEach((members) => {
    if (members.length < 5) return;
    const volumes = members.map(id => {
      const node = nodeById.get(id);
      return (node?.totalIn || 0) + (node?.totalOut || 0);
    });
    
    // ── Welford online mean + variance on log-volumes ──────────────────────
    let n = 0, mean = 0, M2 = 0;
    volumes.forEach(v => {
      n++;
      const log_v = Math.log10(v + 1);
      const delta = log_v - mean;
      mean += delta / n;
      M2 += delta * (log_v - mean);
    });
    const std = n > 1 ? Math.sqrt(M2 / n) : 0;

    // ── MAD (Median Absolute Deviation) fallback ───────────────────────────
    // Std-dev collapses to ≈0 on payroll-uniform datasets where 490 employees
    // receive identical amounts and 10 receive 10× more. MAD detects that
    // the 10 outliers are genuinely anomalous even when std is low.
    //   MAD = median(|xi - median(x)|) — robust to outliers, unlike std.
    const sortedVols  = [...volumes].sort((a, b) => a - b);
    const medianVol   = sortedVols[Math.floor(sortedVols.length / 2)];
    const absDeviations = sortedVols.map(v => Math.abs(v - medianVol)).sort((a, b) => a - b);
    const mad = absDeviations[Math.floor(absDeviations.length / 2)];
    // MAD-based z-score uses 1.4826 × MAD as a consistent estimator of σ
    const madSigma = 1.4826 * mad;

    // Variance is "sufficient" if EITHER std OR MAD exceeds its threshold.
    // This prevents the payroll-trap (std≈0, MAD reveals true outliers).
    const peerHasSufficientVariance = std > 0.5 || madSigma > ENGINE_CONFIG.STAT_MIN_MAD_SIGMA;
    if (peerHasSufficientVariance) hasSufficientVariance = true;

    members.forEach((id, i) => {
      const log_v = Math.log10(volumes[i] + 1);
      let z = 0;
      if (std > 0.5) {
        // Standard log-volume Z-score
        z = roundTo((log_v - mean) / std, 4);
      } else if (madSigma > ENGINE_CONFIG.STAT_MIN_MAD_SIGMA) {
        // MAD-based Z-score — more robust on uniform/near-uniform distributions
        z = roundTo((volumes[i] - medianVol) / (madSigma + 1), 4);
      }
      if (Math.abs(z) >= ENGINE_CONFIG.STAT_Z_THRESHOLD && !trustedEntities.has(id)) zScores.set(id, z);
    });
  });

  // Phase 1c: Edge Reputation
  emitProgress("Scoring edge reputation");
  const edgeRep = computeEdgeReputation(txs);
  const edgeRiskByNode = buildEdgeRiskByNode(edges, edgeRep);

  // Phase 2: Raw Detectors (deterministic order)
  emitProgress("Running RT-001 to RT-009 detectors");
  // detectRT001 now returns { cycleConfidence, cycleInstances } — destructure to keep rRT001 as the Map
  const rt001Result  = detectRT001(nodes, edges);
  const rRT001       = rt001Result.cycleConfidence; // Map<nodeId, {conf,expl,edgeIndices}>
  const rRT002 = detectRT002(nodes);
  const rt003Result = hasPreciseTime ? detectRT003(txs) : { confMap: new Map(), pairs: [] };
  const rRT003 = rt003Result.confMap;
  const rRT004 = detectRT004(nodes, edges, profiles, rRT003);
  const rRT005 = detectRT005(nodes, profiles);
  const rRT006 = detectRT006(nodes, profiles);
  const rt007Result = detectRT007(nodes, edges, profiles, trustedEntities);
  const rRT007 = rt007Result.confMap;
  const rt008Result = detectRT008(txs, trustedEntities);
  const rRT008 = rt008Result.confMap;
  const cycleNodeSet = new Set();
  rRT001.forEach((_, nodeId) => cycleNodeSet.add(nodeId));
  const rRT009 = hasPreciseTime ? detectRT009(nodes, edges, cycleNodeSet) : new Map();

  emitProgress("Running RT-010 betweenness centrality");
  const rRT010 = detectRT010(nodes, edges, trustedEntities, new Set());

  // Synthesis Loop
  emitProgress("Synthesizing results");
  const traces = [];
  const results = {};

  nodes.forEach(node => {
    // IMPORTANT: trusted entities are NOT skipped here.
    // A whitelisted entity inside a ring, scatter, or cascade must still be detected.
    // applySuppression() zeros only RT-002 and RT-005 for trusted entities;
    // all primary fraud patterns (RT-001, RT-006, RT-008, RT-009) survive.
    const edgeRisk = edgeRiskByNode.get(node.id);
    const edgeRepRisk = edgeRisk?.risk || 0;
    const nodeEdgeMotifs = edgeRisk?.motifs || [];
    const rawScores = {};
    if (rRT001.has(node.id)) rawScores.rt001 = rRT001.get(node.id);
    if (rRT002.has(node.id)) rawScores.rt002 = rRT002.get(node.id);
    if (rRT003.has(node.id)) rawScores.rt003 = rRT003.get(node.id);
    if (rRT004.has(node.id)) rawScores.rt004 = rRT004.get(node.id);
    if (rRT005.has(node.id)) rawScores.rt005 = rRT005.get(node.id);
    if (rRT006.has(node.id)) rawScores.rt006 = rRT006.get(node.id);
    if (rRT007.has(node.id)) rawScores.rt007 = rRT007.get(node.id);
    if (rRT008.has(node.id)) rawScores.rt008 = rRT008.get(node.id);
    if (rRT009.has(node.id)) rawScores.rt009 = rRT009.get(node.id);
    if (rRT010.has(node.id)) rawScores.rt010 = rRT010.get(node.id);

    const { adjusted, details: suppressedAlerts } = applySuppression(node.id, rawScores, profiles, trustedEntities);
    const corroboration = computeCorroborationScore(node.id, adjusted);
    const certParams = computeFinalCertainty(node.id, adjusted, corroboration, profiles, zScores, edgeRepRisk);

    if (certParams.severity !== 'CLEAN' && certParams.severity !== 'MONITORING') {
      const profile = profiles.get(node.id);
      const ruleAnalysis = [];
      certParams.sortedRules.forEach(rule => {
        const adjObj = adjusted[rule];
        if (adjObj && adjObj.conf > 0) {
          ruleAnalysis.push({ rule: rule.toUpperCase(), adjustedScore: roundTo(adjObj.conf, 2), explanation: adjObj.expl || adjObj.explanation || "No detector explanation available.", edgeIndices: adjObj.edgeIndices || [] });
        }
      });
      if (edgeRepRisk > 0) {
        ruleAnalysis.push({ rule: "EDGE_RISK", adjustedScore: roundTo(edgeRepRisk, 2), explanation: `Pairwise motifs: ${[...new Set(nodeEdgeMotifs)].join(", ")}`, edgeIndices: [] });
      }
      const topEvidence = ruleAnalysis.sort((a,b) => b.adjustedScore - a.adjustedScore).slice(0, 3);
      const ruleLabels = { RT001:'circular ring', RT002:'aggregator hub', RT003:'velocity structuring', RT004:'agent collusion', RT005:'pass-through pipe', RT006:'scatter attack', RT007:'dense community', RT008:'sub-threshold aggregate', RT009:'temporal cascade', EDGE_RISK:'suspicious patterns' };
      const topRuleNames = topEvidence.slice(0, 2).map(e => ruleLabels[e.rule] || e.rule).join(' and ');
      const archetypeLabel = profile.archetype.replace(/_/g, ' ');
      const mutantPrefix = profile.isTemporalMutant ? 'Sleeper account — ' : '';
      const executiveSummary = `${mutantPrefix}${archetypeLabel} flagged for ${topRuleNames} (${certParams.severity}, ${Math.round(certParams.certainty * 100)}%).`;
      let narrative = `Account exhibits ${archetypeLabel} behavior with structural anomalies.`;
      if (profile.isTemporalMutant) narrative = `Behavioral Mutation: entity shifted patterns. ${narrative}`;
      if (edgeRepRisk > 0.5) narrative += ` High-risk relationship memory (${[...new Set(nodeEdgeMotifs)].join(", ")}).`;
      if (certParams.severity === 'CRITICAL') narrative = `CRITICAL: ${narrative} Multiple overlapping indicators confirmed.`;

      // Chronological Narrative: resolve ALL edgeIndices from triggered rules into timestamped story
      const allEdgeIdx = new Set();
      ruleAnalysis.forEach(ra => (ra.edgeIndices || []).forEach(idx => allEdgeIdx.add(idx)));
      const chronology = [...allEdgeIdx]
        .map(idx => edges[idx])
        .filter(e => e && e.ts != null)
        .sort((a, b) => a.ts - b.ts)
        .map(e => {
          const d = new Date(e.ts);
          const dateStr = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
          const timeStr = `${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`;
          const amtStr = `KES ${(e.amount||0).toLocaleString()}`;
          return { ts: e.ts, from: e.source, to: e.target, amount: e.amount, channel: e.channel, idx: e.idx,
            sentence: `On ${dateStr} at ${timeStr}, ${e.source} sent ${amtStr} to ${e.target} via ${e.channel || 'MPESA'}.` };
        });

      const trace = {
        nodeId: node.id, certainty: certParams.certainty, severity: certParams.severity,
        dominantRule: certParams.dominantRule.toUpperCase(), escalationPath: certParams.escalationPath,
        triggeredRules: certParams.triggeredRules, topEvidence, ruleAnalysis, suppressedAlerts,
        corroborationScore: corroboration.score, corroborationExplanation: certParams.corroborationExplanation,
        executiveSummary, narrative, chronology,
        behavioralProfile: {
          archetype: profile.archetype, archetypeConfidence: roundTo(profile.archetypeScore, 2),
          probabilities: profile.probabilities, neighborLegitimacyScore: roundTo(profile.neighborLegitimacyScore, 2),
          isTemporalMutant: profile.isTemporalMutant, mutationReason: profile.mutationReason
        },
        verdictSentence: executiveSummary
      };
      traces.push(trace);
      results[node.id] = trace;
    }
  });

  const pats = {
    results, traces, hasPreciseTime, hasSufficientVariance, zScores,
    cycles: new Set(), hubs: new Set(), velocityNodes: new Set(),
    collusionNodes: new Set(), passthroughNodes: new Set(),
    scatterNodes: new Set(), denseNodes: new Set(), rt008Nodes: new Set(),
    rt010Nodes: new Set(),  // bridge/coordinator nodes (betweenness centrality)
    zScoreEscalations: new Set(), zScoreAnomalies: new Set(),
    velocityPairs: rt003Result.pairs, denseCommunities: rt007Result.communities,
    rt008Pairs: rt008Result.pairs,
    // Cycle instance metadata (from anti-hallucination top-K selection)
    cycleInstances: rt001Result.cycleInstances || [],
    statMeta: { peerGroupCount: peerGroups.size, zScoreCount: zScores.size }
  };
  traces.forEach(t => {
    if (t.escalationPath.includes('pure-statistical-anomaly')) {
      pats.zScoreAnomalies.add(t.nodeId);
      if (zScores.get(t.nodeId) >= ENGINE_CONFIG.STAT_ESCALATION_Z) pats.zScoreEscalations.add(t.nodeId);
    }
    t.triggeredRules.forEach(rule => {
          if (rule === 'rt001') pats.cycles.add(t.nodeId);
          if (rule === 'rt002') pats.hubs.add(t.nodeId);
          if (rule === 'rt003') pats.velocityNodes.add(t.nodeId);
          if (rule === 'rt004') pats.collusionNodes.add(t.nodeId);
          if (rule === 'rt005') pats.passthroughNodes.add(t.nodeId);
          if (rule === 'rt006') pats.scatterNodes.add(t.nodeId);
          if (rule === 'rt007') pats.denseNodes.add(t.nodeId);
          if (rule === 'rt008') pats.rt008Nodes.add(t.nodeId);
    });
  });

  return pats;
}
self.onerror = (e) => {
  try { self.postMessage({ __error: true, message: (e && e.message) || "Unknown worker error" }); } catch (err) { void err; }
};

self.onmessage = async function (e) {
  try {
    const emitProgress = (message) => self.postMessage({ __progress: true, message });
    const { txs, trustedEntitiesArray, engineConfig } = e.data || {};
    if (engineConfig) {
      Object.assign(ENGINE_CONFIG, engineConfig);
      // Settings modal emits RT003_VELOCITY_WINDOW_MS (a single value) but the worker
      // uses RT003_WINDOWS (an array of multi-window configs). Sync them so the UI
      // actually controls the behaviour it claims to control — a false-control is a
      // forensic integrity failure (RULESET_SHA256 would claim a change that had no effect).
      if (engineConfig.RT003_VELOCITY_WINDOW_MS && !engineConfig.RT003_WINDOWS) {
        const base = ENGINE_CONFIG.RT003_VELOCITY_WINDOW_MS;
        ENGINE_CONFIG.RT003_WINDOWS = [
          { ms: base,       minCount: 3,  weight: 1.00 },  // primary burst window
          { ms: base * 6,   minCount: 5,  weight: 0.75 },  // extended session window
          { ms: base * 24,  minCount: 8,  weight: 0.50 },  // daily-pattern window
          { ms: base * 288, minCount: 15, weight: 0.25 }   // multi-day window
        ];
      }
    }
    
    if (!Array.isArray(txs)) {
      self.postMessage({ __error: true, message: "Worker received malformed payload (txs not an array)" });
      return;
    }
    
    emitProgress("Parsing timestamps");
    for (let i = 0; i < txs.length; i++) {
      if (txs[i].timestamp) {
        const parsed = new Date(txs[i].timestamp).getTime();
        txs[i].ts = Number.isFinite(parsed) ? parsed : null;
      } else {
        txs[i].ts = null;
      }
    }

    const trustedEntities = new Set(trustedEntitiesArray || []);
    emitProgress("Building graph");
    const { nodes, edges } = buildGraph(txs);
    const pats = detectPatterns(txs, nodes, edges, trustedEntities, emitProgress);

    emitProgress("Hashing ruleset");
    let rulesetHash = "NOCRYPTO-FALLBACK";
    try {
      const sortedKeys = Object.keys(ENGINE_CONFIG).sort();
      const stableConfig = {};
      sortedKeys.forEach(k => stableConfig[k] = ENGINE_CONFIG[k]);
      
      const configStr = JSON.stringify(stableConfig);
      const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(configStr));
      rulesetHash = Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase().slice(0, 16);
    } catch (err) { void err; }

    const uiNodes = nodes.map(n => {
      const node = { ...n };
      delete node.outNeighbors;
      delete node.inNeighbors;
      return node;
    });
    self.postMessage({
      nodes: uiNodes,
      edges,
      pats: {
        results: pats.results,
        traces: pats.traces,
        hasPreciseTime: pats.hasPreciseTime,
        hasSufficientVariance: pats.hasSufficientVariance,
        zScores: [...pats.zScores.entries()],
        statMeta: pats.statMeta,
        
        // Backward compats — now populated from detector metadata
        cycles: [...pats.cycles], 
        hubs: [...pats.hubs], 
        velocityNodes: [...pats.velocityNodes], 
        collusionNodes: [...pats.collusionNodes], 
        passthroughNodes: [...pats.passthroughNodes], 
        scatterNodes: [...pats.scatterNodes], 
        denseNodes: [...pats.denseNodes], 
        rt008Nodes: [...pats.rt008Nodes],
        rt010Nodes: [...pats.rt010Nodes],
        zScoreEscalations: [...pats.zScoreEscalations], 
        zScoreAnomalies: [...pats.zScoreAnomalies],
        velocityPairs: pats.velocityPairs,
        denseCommunities: pats.denseCommunities,
        rt008Pairs: pats.rt008Pairs,
        
        verifiedHubs: [...trustedEntities],
        // Cycle instance details for rich UI rendering (ring quality, hop count, etc.)
        cycleInstances: (pats.cycleInstances || []).map(c => ({
          nodes: c.nodes,
          conf: c.conf,
          hopCount: c.nodes.length,
          expl: c.expl
        })),
        ENGINE_VERSION: ENGINE_CONFIG.ENGINE_VERSION,
        RULESET_SHA256: rulesetHash
      }
    });
  } catch (err) {
    self.postMessage({ __error: true, message: (err && err.message) || "Worker crashed during analysis" });
  }
};
  
  async function runTest(payload) {
    return new Promise((resolve, reject) => {
      resolveCurrent = resolve;
      rejectCurrent = reject;
      self.onmessage({ data: payload });
    });
  }
  
  module.exports = { runTest };
