// ═══════════════════════════════════════════════════════════════════════════════
// public/graphWorker.js
// Dedicated background thread for heavy O(V+E) graph topology calculations.
// FORENSIC CONSENSUS ENGINE v6.0
// ═══════════════════════════════════════════════════════════════════════════════

let ENGINE_CONFIG = {
  ENGINE_VERSION: "RTX-AML-6.6.1-DEPLOYABLE-POLISH",

  // RT-001 Anti-Hallucination Parameters (added v6.1)
  // MAX_RING_SIZE: hard node-count cap — any cycle with more nodes is silently dropped.
  // MAX_CYCLES_REPORT: top-K gate — only K highest-confidence distinct rings reach pats.cycles.
  // DFS maxSteps is governed by RT001_MAX_STEPS / RT001_MAX_STEPS_LARGE for reproducible tuning.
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
  RT001_MAX_STEPS: 1200, // Limit DFS steps per start node on normal graphs
  RT001_MAX_STEPS_LARGE: 160, // Limit DFS steps per start node on large graphs
  RT001_TEMPORAL_TIGHTNESS_4H: 0.25,
  // FP hardening: random low-value dense graphs contain many accidental cycles.
  // A ring must carry economically meaningful value before it is treated as a forensic ring.
  RT001_MIN_EDGE_AMOUNT: 50000,
  RT001_MIN_TOTAL_AMOUNT: 150000,
  RT001_DATE_ONLY_CONSISTENCY: 0.90,
  
  // RT-002: Peer-normalized Hubs
  RT002_HUB_PERCENTILE: 0.985,
  RT002_HUB_MIN_DEG: 20,
  RT002_OPERATIONAL_SUPPRESSION: true,
  RT002_STANDALONE_MAX_CONF: 0.48,
  RT002_OPERATIONAL_MAX_CONF: 0.22,
  RT002_MIN_ABNORMAL_OUTFLOW_RATIO: 0.55,
  
  // RT-003: Multi-window Velocity
  RT003_WINDOWS: [
    {ms: 300000, minCount: 4, weight: 1.0},        // 5 min true burst
    {ms: 600000, minCount: 5, weight: 0.75},       // 10 min rapid burst
    {ms: 900000, minCount: 6, weight: 0.50}        // 15 min maximum for velocity; longer windows are not velocity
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
  RT005_MIN_MATERIAL_AMOUNT: 50000,
  RT005_OPERATIONAL_SUPPRESS: true,
  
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
  // FP hardening: cascades must preserve value and carry material volume.
  RT009_MIN_EDGE_AMOUNT: 50000,
  RT009_MIN_CONSISTENCY: 0.85,
  
  // Phase 3 & 4: Confidence & Escalation
  CONFIDENCE_TRIGGER_THRESHOLD: 0.25,
  CONFIDENCE_MIN_STANDALONE: 0.60,
  CORROBORATION_STRONG_THRESHOLD: 1.8,
  
  // Z-Score: Peer-group normalized
  STAT_Z_THRESHOLD: 3.0,
  // v6.3: pure statistical anomalies are watchlist context, not flagged findings.
  STAT_MAX_WATCHLIST_NODES: 25,
  STAT_MIN_WATCHLIST_VOLUME: 100000,
  STAT_UNSTABLE_BASELINE_FRACTION: 0.05,
  STAT_ESCALATION_Z: 4.5,
  STAT_PRECISION: 4,
  STAT_MIN_VARIANCE_DEGREE: 1.5,
  STAT_MIN_VARIANCE_VOLUME: 10000.0,
  STAT_MIN_MAD_SIGMA: 5000.0,   // MAD-based σ floor — fires on payroll outliers where std≈0
};

function roundTo(val, dec) {
  return Number(val.toFixed(dec));
}

function hasPreciseTimeComponent(ts) {
  if (!ts) return false;
  const d = new Date(ts);
  return d.getUTCHours() !== 0 || d.getUTCMinutes() !== 0 || d.getUTCSeconds() !== 0 || d.getUTCMilliseconds() !== 0;
}

function amountMaterialityPass(amounts, { strictDateOnly = false } = {}) {
  const vals = (amounts || []).filter(a => Number.isFinite(a) && a > 0);
  if (!vals.length) return false;
  const minA = Math.min(...vals);
  const totalA = vals.reduce((a, b) => a + b, 0);
  const minEdge = ENGINE_CONFIG.RT001_MIN_EDGE_AMOUNT || 50000;
  const minTotal = ENGINE_CONFIG.RT001_MIN_TOTAL_AMOUNT || 150000;
  if (minA >= minEdge && totalA >= minTotal) return true;
  // Allow smaller edges only where the loop is almost perfectly conserved and still material overall.
  const maxA = Math.max(...vals);
  const consistency = maxA > 0 ? minA / maxA : 0;
  if (!strictDateOnly && consistency >= 0.95 && totalA >= minTotal * 1.25) return true;
  return false;
}

function hasTimestampTimeComponent(value) {
  if (value == null) return false;
  if (typeof value === "number") {
    const d = new Date(value);
    return d.getUTCHours() !== 0 || d.getUTCMinutes() !== 0 || d.getUTCSeconds() !== 0 || d.getUTCMilliseconds() !== 0;
  }
  const s = String(value).trim();
  const m = s.match(/(?:T|\s)(\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?/i);
  if (!m) return false;
  const hh = Number(m[1] || 0), mm = Number(m[2] || 0), ss = Number(m[3] || 0), ms = Number((m[4] || "0").padEnd(3, "0"));
  // For precision-first AML, midnight-only strings are treated as date-only exports.
  // This prevents SACCO/batch files normalized to 00:00:00 from becoming false velocity bursts.
  return hh !== 0 || mm !== 0 || ss !== 0 || ms !== 0;
}

function edgeHasPreciseTime(edge) {
  if (!edge || edge.ts == null) return false;
  if (edge.hasTimePrecision === true) return true;
  if (edge.hasTimePrecision === false) return false;
  const d = new Date(edge.ts);
  return d.getUTCHours() !== 0 || d.getUTCMinutes() !== 0 || d.getUTCSeconds() !== 0 || d.getUTCMilliseconds() !== 0;
}



function inferEntityType(id = "") {
  const s = String(id || "").trim().toUpperCase();
  if (/^AGENT[_\-\s]?/.test(s)) return "agent";
  if (/^TILL[_\-\s]?/.test(s)) return "till";
  if (/^(PAYROLL|SALARY|EMPLOYER)[_\-\s]?/.test(s)) return "payroll";
  if (/^SACCO[_\-\s]?/.test(s)) return "sacco";
  if (/^MERCHANT[_\-\s]?/.test(s)) return "merchant";
  if (/^(CORP|COMPANY|BUSINESS|BIZ)[_\-\s]?/.test(s)) return "corporate";
  if (/^BANK[_\-\s]?/.test(s)) return "bank";
  if (/^CHURCH[_\-\s]?/.test(s)) return "church";
  if (/^SCHOOL[_\-\s]?/.test(s)) return "school";
  return "unknown";
}

function isOperationalEntity(id, profile) {
  const type = inferEntityType(id);
  if (["agent", "till", "merchant", "payroll", "sacco", "corporate", "bank", "school", "church"].includes(type)) return true;
  const arch = profile?.archetype || "";
  return ["mobile_agent", "merchant_collector", "payroll_disburser", "sacco_cooperative", "government_disburser", "school_fee_collector", "bill_payment_aggregator", "landlord_collector"].includes(arch);
}

function uniqueInts(values) {
  return [...new Set((values || []).filter(Number.isFinite))];
}

function edgeOverlapRatio(a = [], b = []) {
  const A = new Set((a || []).filter(Number.isFinite));
  const B = new Set((b || []).filter(Number.isFinite));
  if (!A.size || !B.size) return 0;
  let shared = 0;
  A.forEach(x => { if (B.has(x)) shared++; });
  return shared / Math.min(A.size, B.size);
}

const SEVERITY_RANK = { CLEAN: 0, MONITORING: 1, LOW: 2, MEDIUM: 3, COLLUSION: 4, HIGH: 4, CRITICAL: 5 };
const RANK_TO_SEVERITY = ["CLEAN", "MONITORING", "LOW", "MEDIUM", "HIGH", "CRITICAL"];
function capSeverity(severity, cap) {
  const s = String(severity || "CLEAN").toUpperCase();
  const c = String(cap || "CRITICAL").toUpperCase();
  const sr = SEVERITY_RANK[s] ?? 0;
  const cr = SEVERITY_RANK[c] ?? 5;
  return sr <= cr ? s : (RANK_TO_SEVERITY[cr] || "MEDIUM");
}

function hasDirectEvidence(scoreObj) {
  return Array.isArray(scoreObj?.edgeIndices) && scoreObj.edgeIndices.length > 0;
}

function ruleEvidenceStrength(rule, scoreObj, edges) {
  const idxs = uniqueInts(scoreObj?.edgeIndices || []);
  const vals = idxs.map(i => edges?.[i]?.amount || 0).filter(v => v > 0);
  const total = vals.reduce((s, v) => s + v, 0);
  const countScore = Math.min(1, idxs.length / 10);
  const valueScore = Math.min(1, total / 1000000);
  return roundTo(Math.max(scoreObj?.conf || 0, 0.4 * countScore + 0.6 * valueScore), 4);
}

function evidenceSchema(rule, nodeId, scoreObj, edges, suppressionReasons = [], escalationReasons = []) {
  const directEdgeIndices = uniqueInts(scoreObj?.edgeIndices || []);
  const rel = uniqueInts(scoreObj?.relatedEdgeIndices || []);
  return {
    rule: String(rule || "").toUpperCase().replace(/^RT/, "RT-"),
    nodeIds: [nodeId],
    directEdgeIndices,
    relatedEdgeIndices: rel.filter(i => !directEdgeIndices.includes(i)),
    confidenceRaw: roundTo(scoreObj?.rawConf ?? scoreObj?.conf ?? 0, 4),
    confidenceAdjusted: roundTo(scoreObj?.conf ?? 0, 4),
    severityCandidate: scoreObj?.severityCandidate || "MONITORING",
    evidenceStrength: ruleEvidenceStrength(rule, scoreObj, edges),
    independenceGroup: scoreObj?.independenceGroup || String(rule || "structural"),
    explanation: scoreObj?.expl || scoreObj?.explanation || "No detector explanation available.",
    suppressionReasons,
    escalationReasons
  };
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
    tx.idx = idx; // stable source-row/edge lineage for all detectors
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
    return { source: tx.sender, target: tx.receiver, amount: amt, ts: tx.ts, channel: tx.channel || "MPESA", idx, hasTimePrecision: !!tx.hasTimePrecision };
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

    const monthCounts = new Map();
    timeline.forEach(t => {
      if (Number.isFinite(t.ts)) {
        const m = new Date(t.ts).getUTCMonth();
        monthCounts.set(m, (monthCounts.get(m) || 0) + 1);
      }
    });
    let dominantTxnMonth = null, dominantTxnMonthCount = -1;
    monthCounts.forEach((count, month) => {
      if (count > dominantTxnMonthCount) { dominantTxnMonth = month; dominantTxnMonthCount = count; }
    });
    const isSchoolFeeSeason = dominantTxnMonth === 0 || dominantTxnMonth === 4 || dominantTxnMonth === 8;
    if (inCounterparties.size > 50 && isSchoolFeeSeason) rawScores.school_fee_collector += 30;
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

    const idUpper = String(node.id || "").toUpperCase();
    const operationalTag = /^(TILL|AGENT)[_\s-]*\d+/.test(idUpper);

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
      dataQuality,
      operationalTag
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
  
  // Simple BFS for distances. Use a head pointer, not Array.shift(), so large
  // institutional graphs do not degrade to O(N²) queue behavior.
  const q = [...trustedEntities];
  for (let head = 0; head < q.length; head++) {
    const u = q[head];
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
  const edgeRep = new Map(); // "u|v" -> { score, motifs, count, edgeIndices }
  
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
      edgeRep.set(key, { score: Math.min(1.0, risk), motifs, count: tl.length, edgeIndices: tl.map(t => t.idx).filter(Number.isFinite) });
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
  edges.forEach(e => { if (e.amount >= (ENGINE_CONFIG.RT001_MIN_EDGE_AMOUNT || 50000)) edgeAdj.get(e.source).push(e); });
  edgeAdj.forEach(list => list.sort((a, b) => (b.amount - a.amount) || ((a.ts || 0) - (b.ts || 0))));

  const MAX_DEPTH       = ENGINE_CONFIG.RT001_MAX_DEPTH;
  const MAX_RING_SIZE   = ENGINE_CONFIG.RT001_MAX_RING_SIZE   || 12; // hard node-count cap per ring
  const MAX_CYCLES_RPT  = ENGINE_CONFIG.RT001_MAX_CYCLES_REPORT || 20; // top-K gate
  const VARIANCE_THRESHOLD = ENGINE_CONFIG.RT001_AMOUNT_CONSISTENCY;
  const nodeIdx = new Map(nodes.map((n, i) => [n.id, i]));

  const isLargeGraph = nodes.length > 2000 || edges.length > 20000;
  // Reduced from 2500/240 — prevents runaway DFS that discovers too many overlapping cycles
  const maxSteps   = isLargeGraph
    ? (ENGINE_CONFIG.RT001_MAX_STEPS_LARGE || 160)
    : (ENGINE_CONFIG.RT001_MAX_STEPS || 1200);
  const maxBranches = isLargeGraph ? 5 : 10;
  const MAX_COLLECT = MAX_CYCLES_RPT * 12; // collect a multiple of K, keep the best K

  const startNodes = isLargeGraph
    ? (() => {
        const eligible = nodes.filter(n => n.inDeg > 0 && n.outDeg > 0);
        const byDegree = [...eligible]
          .sort((a, b) => (b.deg - a.deg) || (((b.totalIn||0)+(b.totalOut||0)) - ((a.totalIn||0)+(a.totalOut||0))))
          .slice(0, 1200);
        const material = eligible
          .filter(n => ((n.totalIn||0)+(n.totalOut||0)) >= (ENGINE_CONFIG.RT001_MIN_TOTAL_AMOUNT || 150000) * 2)
          .sort((a,b)=>(((b.totalIn||0)+(b.totalOut||0))-((a.totalIn||0)+(a.totalOut||0))))
          .slice(0, 1500);
        const m = new Map();
        [...byDegree, ...material].forEach(n => m.set(n.id, n));
        return [...m.values()];
      })()
    : nodes;

  const rawInstances = []; // {nodes:string[], conf:number, expl:string, edgeIndices:number[], ringSize, timeSpan, amountConsistency, precise, severityCandidate}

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

      if (nIdx == null) continue;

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
            const precise = loopEdges.every(edgeHasPreciseTime);

            const dateOnlyOrWeakTime = !precise;
            const requiredConsistency = dateOnlyOrWeakTime
              ? (ENGINE_CONFIG.RT001_DATE_ONLY_CONSISTENCY || 0.90)
              : VARIANCE_THRESHOLD;
            if (amountConsistency < requiredConsistency) {
              pathEdges.pop();
              continue;
            }
            if (!amountMaterialityPass(amounts, { strictDateOnly: dateOnlyOrWeakTime })) {
              pathEdges.pop();
              continue;
            }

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
            let explanation = `Material circular-flow ring: ${ringSize} hops, ${Math.round(amountConsistency * 100)}% amount consistency.${tight}${sizePenalty > 0 ? ' Size penalty applied.' : ''}`;

            if (ringSize === 2) {
              if (!precise) {
                conf -= 0.3;
                explanation = `Material reciprocal transfer loop: ${Math.round(amountConsistency * 100)}% amount consistency. Date-only timestamps limit temporal confidence.`;
              } else {
                explanation = `Material reciprocal transfer loop: ${Math.round(amountConsistency * 100)}% amount consistency.${tight}`;
              }
            } else if (!precise) {
              explanation += " Date-only timestamps limit temporal confidence.";
            }

            const cycleNodeIds = [...new Set(loopEdges.flatMap(e => [e.source, e.target]))];
            let severityCandidate = "LOW";
            if (ringSize === 2) {
              if (!precise) severityCandidate = "LOW";
              else if (timeSpan == null || timeSpan > 4 * 3600000 || amountConsistency < 0.85) severityCandidate = "MEDIUM";
              else severityCandidate = "HIGH";
            } else {
              if (precise && amountConsistency >= 0.90 && timeSpan != null && timeSpan <= 4 * 3600000) severityCandidate = "CRITICAL";
              else if (amountConsistency >= 0.80 && (timeSpan == null || timeSpan <= 24 * 3600000)) severityCandidate = "HIGH";
              else severityCandidate = "MEDIUM";
            }
            rawInstances.push({ nodes: cycleNodeIds, conf, expl: explanation, edgeIndices, ringSize, timeSpan, amountConsistency, precise, severityCandidate, independenceGroup: "circular-flow" });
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
        cycleConfidence.set(nodeId, { conf: inst.conf, expl: inst.expl, edgeIndices: inst.edgeIndices, ringSize: inst.ringSize, timeSpan: inst.timeSpan, amountConsistency: inst.amountConsistency, precise: inst.precise, severityCandidate: inst.severityCandidate, independenceGroup: "circular-flow" });
      }
    });
  });

  return { cycleConfidence, cycleInstances: topInstances };
}

function detectRT002(nodes, edges = [], profiles = new Map(), trustedEntities = new Set()) {
  const degreesArray = nodes.map(n => n.deg).sort((a,b) => a - b);
  const p95Idx = Math.floor(degreesArray.length * ENGINE_CONFIG.RT002_HUB_PERCENTILE);
  const p95Deg = degreesArray[p95Idx] || 0;

  const inByNode = new Map(nodes.map(n => [n.id, []]));
  const outByNode = new Map(nodes.map(n => [n.id, []]));
  edges.forEach(e => {
    if (inByNode.has(e.target)) inByNode.get(e.target).push(e);
    if (outByNode.has(e.source)) outByNode.get(e.source).push(e);
  });

  const hubConf = new Map();
  nodes.forEach(node => {
    if (node.deg < ENGINE_CONFIG.RT002_HUB_MIN_DEG) return;
    const profile = profiles.get(node.id);
    const entityType = inferEntityType(node.id);
    const operational = isOperationalEntity(node.id, profile) || trustedEntities.has(node.id);
    const degScore = p95Deg > 0 ? Math.min(1.0, node.deg / (p95Deg * 2)) : 0;
    const inboundDominance = node.inDeg / Math.max(1, node.deg);
    const outboundDominance = node.outDeg / Math.max(1, node.deg);
    const amountOutRatio = (node.totalVolOut || 0) / Math.max(1, (node.totalVolIn || 0) + (node.totalVolOut || 0));
    const amountConcentration = Math.max(node.totalVolIn || 0, node.totalVolOut || 0) / Math.max(1, (node.totalVolIn || 0) + (node.totalVolOut || 0));
    let rawScore = 0.35 * degScore + 0.25 * inboundDominance + 0.20 * Math.min(1, node.inDistinct / 50) + 0.20 * amountConcentration;
    const abnormalOutflow = amountOutRatio >= ENGINE_CONFIG.RT002_MIN_ABNORMAL_OUTFLOW_RATIO && outboundDominance >= 0.15;
    if (operational && !abnormalOutflow) rawScore *= 0.25;
    else if (operational) rawScore *= 0.55;
    if (rawScore < 0.25) return;

    // Precision proof package, not every hub-touching transaction.
    // Direct evidence for RT-002 is capped to the most probative rows:
    // top 10 inbound sources + top 3 outbound concentration rows.
    const inboundProof = (inByNode.get(node.id) || [])
      .filter(e => e.idx != null)
      .sort((a,b) => (b.amount || 0) - (a.amount || 0))
      .slice(0, 10);
    const outboundProof = (outByNode.get(node.id) || [])
      .filter(e => e.idx != null)
      .sort((a,b) => (b.amount || 0) - (a.amount || 0))
      .slice(0, 3);
    const ev = uniqueInts([...inboundProof, ...outboundProof].map(e => e.idx));
    if (!ev.length) return;

    const distinctSources = node.inDistinct || new Set((inByNode.get(node.id) || []).map(e => e.source)).size;
    const label = operational ? `${entityType}/operational hub` : "unverified aggregator hub";
    hubConf.set(node.id, {
      conf: Math.min(operational ? ENGINE_CONFIG.RT002_OPERATIONAL_MAX_CONF : 0.70, rawScore),
      rawConf: rawScore,
      expl: `${label}: ${distinctSources} distinct inbound counterparties (${node.deg} transactions; ${Math.round(inboundDominance*100)}% inbound, ${Math.round(amountOutRatio*100)}% outgoing value). RT-002 direct evidence is capped to a compact proof package and is review-only unless corroborated by stronger evidence.`,
      edgeIndices: ev,
      relatedEdgeIndices: ev,
      entityType,
      operational,
      distinctSources,
      severityCandidate: operational ? "MONITORING" : "MEDIUM",
      independenceGroup: "hub-topology"
    });
  });
  return hubConf;
}

function detectRT003(txs) {
  const pm = new Map();
  txs.forEach(tx => {
    if (tx.ts == null || isNaN(tx.ts)) return; 
    const k = `${tx.sender}→${tx.receiver}`; 
    if (!pm.has(k)) pm.set(k, []); 
    if (tx.hasTimePrecision !== true) return;
    pm.get(k).push({ t: tx.ts, amount: tx.amount || 0, idx: tx.idx, precise: true });
  });
  
  const velConf = new Map();
  const velPairs = []; 
  
  pm.forEach((ents, pair) => {
    ents.sort((a, b) => a.t - b.t);
    const windowHits = [];
    
    (ENGINE_CONFIG.RT003_WINDOWS || []).filter(win => Number(win.ms) <= 900000).forEach(win => {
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
    const ctrProximity = aggregate > ENGINE_CONFIG.RT003_CTR_PROXIMITY_LOWER && aggregate < ENGINE_CONFIG.RT003_CTR_PROXIMITY_UPPER ? 0.3 : aggregate > 500000 ? 0.1 : 0;
    // Precision gate: a burst needs either amount repetition or threshold/volume proximity.
    if (!bestHit.isUniform && ctrProximity <= 0) return;
    const conf = Math.min(1.0, windowScore * 0.5 + uniformityBonus + ctrProximity);
    const expl = `${bestHit.count} rapid transfers. ${bestHit.isUniform ? 'Amounts are near-identical.' : ''}`;
    
    const [from, to] = pair.split("→");
    const exFrom = velConf.get(from);
    if (!exFrom || conf > exFrom.conf) velConf.set(from, { conf, expl, edgeIndices: uniqueInts(bestHit.edgeIndices), severityCandidate: aggregate >= 1000000 ? "HIGH" : "MEDIUM", aggregate, independenceGroup: "velocity-burst" });
    const exTo = velConf.get(to);
    if (!exTo || conf > exTo.conf) velConf.set(to, { conf, expl, edgeIndices: uniqueInts(bestHit.edgeIndices), severityCandidate: aggregate >= 1000000 ? "HIGH" : "MEDIUM", aggregate, independenceGroup: "velocity-burst" });
    
    velPairs.push({ from, to, count: bestHit.count, amounts: bestHit.amounts, isUniform: bestHit.isUniform, timeSpanMs: bestHit.timeSpanMs || 0, edgeIndices: uniqueInts(bestHit.edgeIndices), aggregate });
  });
  
  return { confMap: velConf, pairs: velPairs };
}

function detectRT004(nodes, edges, profiles, velConf) {
  const collConf = new Map();
  const inEdges = new Map(nodes.map(n => [n.id, []]));
  const outEdges = new Map(nodes.map(n => [n.id, []]));
  edges.forEach(e => {
    if (inEdges.has(e.target)) inEdges.get(e.target).push(e);
    if (outEdges.has(e.source)) outEdges.get(e.source).push(e);
  });

  nodes.forEach(hub => {
    const hubProfile = profiles.get(hub.id);
    if (!hubProfile) return;
    const hubIdUpper = String(hub.id || '').toUpperCase();
    const isExplicitRogue = /ROGUE|MULE|MASTER|OFFSHORE|HACK|SHADOW/.test(hubIdUpper);
    const operational = isOperationalEntity(hub.id, hubProfile) && !isExplicitRogue;
    if (operational && hubProfile.neighborLegitimacyScore > 0.25) return;

    const inbound = (inEdges.get(hub.id) || []).filter(e => e.idx != null && e.amount >= 50000 && e.ts != null);
    const outbound = (outEdges.get(hub.id) || []).filter(e => e.idx != null && e.amount >= 50000 && e.ts != null);
    if (!inbound.length || !outbound.length) return;

    // A. Directional collusion inherited from true RT-003 bursts.
    const velocitySmurfs = new Set();
    const inheritedIndices = [];
    inbound.forEach(e => {
      const vConf = velConf.get(e.source);
      if (!vConf) return;
      velocitySmurfs.add(e.source);
      inheritedIndices.push(...(vConf.edgeIndices || []));
    });

    // B. Precision fallback: deterministic mule aggregation even when the smurf cadence is hourly,
    // not minute-level RT-003. Require repeated/material, near-uniform inbound clusters from 2+ sources
    // followed by a consolidated outbound movement.
    const bySource = new Map();
    inbound.forEach(e => {
      if (!bySource.has(e.source)) bySource.set(e.source, []);
      bySource.get(e.source).push(e);
    });
    const validClusters = [];
    bySource.forEach((list, source) => {
      list.sort((a,b)=>a.ts-b.ts);
      const total = list.reduce((sum,e)=>sum+(e.amount||0),0);
      const amounts = list.map(e=>e.amount||0);
      const maxA = Math.max(...amounts), minA = Math.min(...amounts);
      const uniform = maxA > 0 && (maxA - minA) / maxA <= 0.08;
      const nameHint = /^SMURF|MULE|GHOST|ACC\-/.test(String(source || '').toUpperCase());
      if (list.length >= 3 && total >= 250000 && (uniform || nameHint)) {
        validClusters.push({ source, list, total, firstTs: list[0].ts, lastTs: list[list.length-1].ts });
      }
    });

    let evidenceEdges = [];
    let validSources = new Set([...velocitySmurfs]);
    let totalClusterIn = 0;
    validClusters.forEach(c => {
      validSources.add(c.source);
      totalClusterIn += c.total;
      evidenceEdges.push(...c.list);
    });
    inheritedIndices.forEach(idx => {
      const e = edges[idx];
      if (e) evidenceEdges.push(e);
    });

    if (validSources.size < ENGINE_CONFIG.RT004_MIN_VALID_SMURFS) return;
    if (totalClusterIn === 0) {
      evidenceEdges = inbound.filter(e => validSources.has(e.source));
      totalClusterIn = evidenceEdges.reduce((sum,e)=>sum+(e.amount||0),0);
    }
    const firstInTs = Math.min(...evidenceEdges.map(e=>e.ts).filter(Number.isFinite));
    const lastInTs = Math.max(...evidenceEdges.map(e=>e.ts).filter(Number.isFinite));
    const candidateOuts = outbound.filter(o => o.ts >= firstInTs && o.ts - firstInTs <= 24 * 3600000)
      .sort((a,b)=>(b.amount||0)-(a.amount||0));
    const out = candidateOuts[0];
    const outRatio = out && totalClusterIn > 0 ? (out.amount || 0) / totalClusterIn : 0;
    if (!out || outRatio < 0.60) return;

    evidenceEdges.push(out);
    const edgeIndices = uniqueInts(evidenceEdges.map(e => e.idx));
    const conf = Math.min(0.92, 0.45 + Math.min(0.25, validSources.size / 10) + Math.min(0.22, outRatio * 0.22));
    const expl = `Directional mule aggregation: ${validSources.size} repeated/material source cluster(s) feed ${hub.id}, followed by consolidated outbound KES ${Math.round(out.amount||0).toLocaleString()} (${Math.round(outRatio*100)}% of clustered inflow).`;
    const obj = { conf, expl, edgeIndices, severityCandidate: outRatio >= 0.80 && totalClusterIn >= 500000 ? "HIGH" : "MEDIUM", independenceGroup: "directional-collusion", sourceCount: validSources.size, aggregateIn: totalClusterIn, aggregateOut: out.amount || 0 };
    collConf.set(hub.id, obj);
    validSources.forEach(s => collConf.set(s, obj));
  });
  return collConf;
}

function detectRT005(nodes, profiles, edges = []) {
  const ptConf = new Map();
  const inEdges = new Map(nodes.map(n => [n.id, []]));
  const outEdges = new Map(nodes.map(n => [n.id, []]));
  edges.forEach(e => {
    if (inEdges.has(e.target)) inEdges.get(e.target).push(e);
    if (outEdges.has(e.source)) outEdges.get(e.source).push(e);
  });

  nodes.forEach(node => {
    const profile = profiles.get(node.id);
    if (!profile) return;
    if (ENGINE_CONFIG.RT005_OPERATIONAL_SUPPRESS && isOperationalEntity(node.id, profile) && !profile.isTemporalMutant) return;
    if ((node.totalIn || 0) < ENGINE_CONFIG.RT005_MIN_MATERIAL_AMOUNT || (node.totalOut || 0) < ENGINE_CONFIG.RT005_MIN_MATERIAL_AMOUNT) return;
    if (profile.outCpCount > ENGINE_CONFIG.RT005_MAX_OUT_COUNTERPARTIES && profile.flowBias > 0.2) return;
    if (profile.probabilities['payroll_disburser'] > 0.35 || profile.probabilities['merchant_collector'] > 0.45 || profile.probabilities['sacco_cooperative'] > 0.35) return;

    const ins = (inEdges.get(node.id) || []).filter(e => e.ts != null).sort((a,b)=>a.ts-b.ts);
    const outs = (outEdges.get(node.id) || []).filter(e => e.ts != null).sort((a,b)=>a.ts-b.ts);
    if (!ins.length || !outs.length) return;
    const maxWindow = ENGINE_CONFIG.RT005_MAX_WINDOW_H * 3600000;
    let best = null;
    for (const inE of ins) {
      const post = outs.filter(o => o.ts >= inE.ts && o.ts - inE.ts <= maxWindow);
      if (!post.length) continue;
      let sumOut = 0;
      const used = [];
      for (const o of post) {
        if (sumOut >= inE.amount * 1.10) break;
        sumOut += o.amount || 0;
        used.push(o);
      }
      const ratio = inE.amount > 0 ? Math.min(sumOut, inE.amount) / Math.max(sumOut, inE.amount) : 0;
      if (ratio < ENGINE_CONFIG.RT005_PT_RATIO) continue;
      const span = used.length ? used[used.length - 1].ts - inE.ts : 0;
      const amount = Math.min(sumOut, inE.amount);
      if (!best || ratio > best.ratio || (ratio === best.ratio && amount > best.amount)) {
        best = { inE, outs: used, ratio, span, amount };
      }
    }
    if (!best) return;
    const narrowWindowBonus = best.span < 3600000 ? 0.25 : best.span < 6*3600000 ? 0.12 : 0;
    const amountScore = Math.min(0.25, best.amount / 2000000);
    const conf = Math.min(1.0, 0.45 + (best.ratio - 0.95) * 4 + narrowWindowBonus + amountScore);
    const edgeIndices = uniqueInts([best.inE.idx, ...best.outs.map(e => e.idx)]);
    ptConf.set(node.id, {
      conf,
      expl: `Pass-through conduit: inbound KES ${Math.round(best.inE.amount).toLocaleString()} followed by KES ${Math.round(best.outs.reduce((s,e)=>s+(e.amount||0),0)).toLocaleString()} out within ${(best.span/3600000).toFixed(1)}h (${Math.round(best.ratio*100)}% preservation).`,
      edgeIndices,
      amountPreservation: best.ratio,
      passAmount: best.amount,
      timeSpanMs: best.span,
      severityCandidate: best.amount >= 500000 && best.span <= 24*3600000 ? "HIGH" : "MEDIUM",
      independenceGroup: "pass-through"
    });
  });
  return ptConf;
}

function detectRT006(nodes, profiles, edges) {
  const scatConf = new Map();
  const nodeOutEdges = new Map(nodes.map(n => [n.id, []]));
  const nodeInEdges = new Map(nodes.map(n => [n.id, []]));
  edges.forEach(e => {
    if (nodeOutEdges.has(e.source)) nodeOutEdges.get(e.source).push(e);
    if (nodeInEdges.has(e.target)) nodeInEdges.get(e.target).push(e);
  });

  nodes.forEach(node => {
    const profile = profiles.get(node.id);
    const idUpper = String(node.id || '').toUpperCase();
    const explicitCompromise = /HACK|COMPROMISED|ATO|TAKEOVER|GHOST|SHADOW|UNKNOWN/.test(idUpper);
    if (profile && isOperationalEntity(node.id, profile) && !profile.isTemporalMutant && !explicitCompromise) return;

    const ins = (nodeInEdges.get(node.id) || []).filter(e => e.idx != null && e.ts != null && e.amount >= ENGINE_CONFIG.RT006_SCATTER_LUMP).sort((a,b)=>(b.amount||0)-(a.amount||0));
    const outsAll = (nodeOutEdges.get(node.id) || []).filter(e => e.idx != null && e.ts != null && e.amount > 0).sort((a,b)=>a.ts-b.ts);
    if (!ins.length || !outsAll.length) return;

    let best = null;
    const maxWindow = ENGINE_CONFIG.PROFILE_SCATTER_RECENCY_WINDOW_MS || (72 * 3600000);
    for (const lump of ins) {
      const outs = outsAll.filter(o => o.ts >= lump.ts && o.ts - lump.ts <= maxWindow);
      const endpoints = new Set(outs.map(o => o.target));
      const sumOut = outs.reduce((s,e)=>s+(e.amount||0),0);
      const ratio = lump.amount > 0 ? sumOut / lump.amount : 0;
      if (endpoints.size < ENGINE_CONFIG.RT006_SCATTER_FANOUT) continue;
      if (ratio < ENGINE_CONFIG.RT006_SCATTER_RATIO) continue;
      const historicalRecipients = new Set(outsAll.filter(o => o.ts < lump.ts).map(o => o.target));
      const newEndpointRate = outs.length ? outs.filter(o => !historicalRecipients.has(o.target)).length / outs.length : 1;
      if (!explicitCompromise && newEndpointRate < 0.65) continue;
      const span = outs.length ? outs[outs.length-1].ts - lump.ts : 0;
      const score = ratio + endpoints.size / 100 + (explicitCompromise ? 0.2 : 0);
      if (!best || score > best.score) best = { lump, outs, endpoints, ratio, span, newEndpointRate, score };
    }
    if (!best) return;
    const conf = Math.min(1.0, 0.62 + Math.min(0.2, (best.endpoints.size - ENGINE_CONFIG.RT006_SCATTER_FANOUT) / 50) + Math.min(0.18, (best.ratio - 0.9) * 1.8) + (explicitCompromise ? 0.08 : 0));
    const edgeIndices = uniqueInts([best.lump.idx, ...best.outs.map(e => e.idx)]);
    scatConf.set(node.id, {
      conf,
      expl: `ATO Scatter: KES ${Math.round(best.lump.amount).toLocaleString()} inbound lump followed by KES ${Math.round(best.outs.reduce((s,e)=>s+(e.amount||0),0)).toLocaleString()} out to ${best.endpoints.size} endpoints within ${(best.span/3600000).toFixed(1)}h (${Math.round(best.ratio*100)}% scatter; ${Math.round(best.newEndpointRate*100)}% new endpoints).`,
      edgeIndices,
      severityCandidate: best.lump.amount >= 500000 && best.endpoints.size >= ENGINE_CONFIG.RT006_SCATTER_FANOUT && best.ratio >= 0.90 ? "CRITICAL" : "HIGH",
      bypassSuppression: true,
      independenceGroup: "scatter-ato",
      scatterRatio: roundTo(best.ratio, 3), endpointCount: best.endpoints.size,
      lumpAmount: best.lump.amount, timeSpanMs: best.span
    });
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
        
        // Density alone is not enough: random dense peer graphs create many accidental communities.
        // Require a forensic companion: funnel-like exits, isolation, or unusual timing.
        const hasForensicCommunityCompanion = entropyBonus > 0 || isolationScore > 0 || nighttimeBonus > 0;
        if (!hasForensicCommunityCompanion) return;

        let conf = density * 0.35 + nighttimeBonus + isolationScore + entropyBonus;
        if (avgLegitimacy > 0.5) conf = density * 0.15; // embedded in legit ecosystem
        conf = Math.min(1.0, conf);
        
        if (conf > 0.25) {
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
        if (!exS || conf > exS.conf) aggConf.set(s, { conf, expl, edgeIndices: uniqueInts(edgeIndices), severityCandidate: windowVol >= 1000000 ? "HIGH" : "MEDIUM", aggregate: windowVol, independenceGroup: "sub-threshold-aggregate" });
        const exR = aggConf.get(r);
        if (!exR || conf > exR.conf) aggConf.set(r, { conf, expl, edgeIndices: uniqueInts(edgeIndices), severityCandidate: windowVol >= 1000000 ? "HIGH" : "MEDIUM", aggregate: windowVol, independenceGroup: "sub-threshold-aggregate" });
        rt008PairsMeta.push({ from: s, to: r, volume: windowVol, count, edgeIndices: uniqueInts(edgeIndices) });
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
        
        const precise = pathEdges.every(edgeHasPreciseTime);
        const minCascadeAmount = ENGINE_CONFIG.RT009_MIN_EDGE_AMOUNT || 50000;
        const minCascadeConsistency = ENGINE_CONFIG.RT009_MIN_CONSISTENCY || 0.85;
        const materialCascade = minAmt >= minCascadeAmount;
        if (precise && consistency >= minCascadeConsistency && materialCascade) {
          const conf = Math.min(1.0, 0.35 + (pathEdges.length * 0.08) + (consistency > 0.92 ? 0.22 : 0.08));
          const edgeIndices = pathEdges.map(e => e.idx);
          const expl = `Material temporal cascade: ${pathEdges.length} hops with ${Math.round(consistency*100)}% volume preservation.`;
          
          pathEdges.forEach(e => {
            if (cycleNodes && (cycleNodes.has(e.source) || cycleNodes.has(e.target))) return;
            const cS = cascadeConf.get(e.source);
            if (!cS || conf > cS.conf) cascadeConf.set(e.source, { conf, expl, edgeIndices: uniqueInts(edgeIndices), severityCandidate: minAmt >= 500000 && consistency >= 0.9 ? "CRITICAL" : "HIGH", amountConsistency: consistency, independenceGroup: "temporal-cascade" });
            const cT = cascadeConf.get(e.target);
            if (!cT || conf > cT.conf) cascadeConf.set(e.target, { conf, expl, edgeIndices: uniqueInts(edgeIndices), severityCandidate: minAmt >= 500000 && consistency >= 0.9 ? "CRITICAL" : "HIGH", amountConsistency: consistency, independenceGroup: "temporal-cascade" });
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
// Called before synthesis and routed through suppression/corroboration like all
// other rules, so coordinator findings stay explainable and suppressible.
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
      edgeIndices: [],
      severityCandidate: "MEDIUM",
      independenceGroup: "bridge-centrality"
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
  payroll_disburser: { rt001: 0.7, rt002: 0.15, rt003: 0.10, rt004: 0.05, rt005: 0.20, rt006: 0.10, rt007: 0.40, rt008: 0.20, rt009: 0.3,  rt010: 0.20, rt011: 0.60 },
  mobile_agent:      { rt001: 0.8, rt002: 0.20, rt003: 0.15, rt004: 0.25, rt005: 0.15, rt006: 0.50, rt007: 0.60, rt008: 0.40, rt009: 0.5,  rt010: 0.35, rt011: 0.60 },
  merchant_collector:{ rt001: 0.8, rt002: 0.15, rt003: 0.60, rt004: 0.70, rt005: 0.60, rt006: 0.50, rt007: 0.50, rt008: 0.40, rt009: 0.6,  rt010: 0.45, rt011: 0.60 },
  sacco_cooperative: { rt001: 0.6, rt002: 0.10, rt003: 0.20, rt004: 0.30, rt005: 0.20, rt006: 0.15, rt007: 0.25, rt008: 0.15, rt009: 0.3,  rt010: 0.20, rt011: 0.60 },
  individual_consumer:{rt001: 1.0, rt002: 0.80, rt003: 0.70, rt004: 0.80, rt005: 0.50, rt006: 0.40, rt007: 0.80, rt008: 0.70, rt009: 0.8,  rt010: 1.00, rt011: 0.60 },
  pass_through_legit:{ rt001: 0.8, rt002: 0.80, rt003: 0.80, rt004: 0.80, rt005: 0.80, rt006: 0.80, rt007: 0.80, rt008: 0.80, rt009: 0.8,  rt010: 0.70, rt011: 0.60 },
  school_fee_collector: { rt001: 0.9, rt002: 0.20, rt003: 0.70, rt004: 0.80, rt005: 0.60, rt006: 0.30, rt007: 0.50, rt008: 0.50, rt009: 0.7, rt010: 0.30, rt011: 0.60 },
  loan_disburser:    { rt001: 0.8, rt002: 0.20, rt003: 0.30, rt004: 0.40, rt005: 0.30, rt006: 0.20, rt007: 0.60, rt008: 0.40, rt009: 0.5, rt010: 0.30, rt011: 0.60 },
  bill_payment_aggregator: { rt001: 0.8, rt002: 0.15, rt003: 0.50, rt004: 0.60, rt005: 0.40, rt006: 0.30, rt007: 0.50, rt008: 0.40, rt009: 0.6, rt010: 0.40, rt011: 0.60 },
  ngo_disburser:     { rt001: 0.8, rt002: 0.25, rt003: 0.40, rt004: 0.50, rt005: 0.40, rt006: 0.30, rt007: 0.60, rt008: 0.40, rt009: 0.5, rt010: 0.40, rt011: 0.60 },
  landlord_collector:{ rt001: 0.9, rt002: 0.30, rt003: 0.60, rt004: 0.70, rt005: 0.60, rt006: 0.40, rt007: 0.70, rt008: 0.60, rt009: 0.7, rt010: 0.50, rt011: 0.60 },
  government_disburser: { rt001: 0.7, rt002: 0.10, rt003: 0.15, rt004: 0.20, rt005: 0.20, rt006: 0.10, rt007: 0.30, rt008: 0.20, rt009: 0.2, rt010: 0.10, rt011: 0.60 },
  unknown:           { rt001: 1.0, rt002: 1.0,  rt003: 0.85, rt004: 0.85, rt005: 0.85, rt006: 1.0,  rt007: 1.0,  rt008: 0.85, rt009: 1.0,  rt010: 1.00, rt011: 0.60 }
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
  const expectedSuppression = { rt001: 0, rt002: 0, rt003: 0, rt004: 0, rt005: 0, rt006: 0, rt007: 0, rt008: 0, rt009: 0, rt010: 0, rt011: 0 };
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
  const LEGIT_SUPP_RULES = { rt002: 0.7, rt005: 0.5, rt007: 0.6, rt008: 0.3, rt001: 0.1, rt006: 0.2, rt009: 0.1, rt010: 0.5, rt011: 0.25 };

  // Explicit High-Trust Hub Suppression (RT-002 Noise Reduction v2)
  const isTrustedHubArchetype = ['mobile_agent', 'merchant_collector', 'sacco_cooperative', 'payroll_disburser', 'government_disburser', 'school_fee_collector'].includes(profile.archetype);
  const strongLegitHubSuppression = (isTrustedHubArchetype && legitimacy > 0.4);
  const extremeLegitHubSuppression = (legitimacy > 0.6 && profile.archetype !== 'unknown');
  const hasCorroboratingNonHub = ['rt001','rt003','rt004','rt005','rt006','rt008','rt009','rt010','rt011']
    .some(r => rawScores[r] && rawScores[r].conf >= ENGINE_CONFIG.CONFIDENCE_TRIGGER_THRESHOLD);

  Object.entries(rawScores).forEach(([rule, scoreObj]) => {
    let archFactor = scoreObj.bypassSuppression ? 1.0 : (expectedSuppression[rule] || 1.0);
    
    // Hard suppression for verified hubs or extremely high legitimacy entities.
    // v6.3 institutional calibration: IDs that are clearly service points (TILL_/AGENT_)
    // are operational infrastructure by default. RT-002 alone must not become a finding.
    if (rule === 'rt002' && profile.operationalTag && !hasCorroboratingNonHub) archFactor = 0;
    else if (rule === 'rt002' && profile.operationalTag && hasCorroboratingNonHub) archFactor = Math.min(archFactor, 0.25);
    else if (rule === 'rt002' && (strongLegitHubSuppression || extremeLegitHubSuppression)) archFactor = 0;

    const legitFactor = scoreObj.bypassSuppression ? 0 : (LEGIT_SUPP_RULES[rule] || 0);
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
  
  'rt002|rt010': 0.55, 'rt003|rt010': 0.85, 'rt004|rt010': 1.1,
  'rt005|rt010': 1.0, 'rt006|rt010': 1.2, 'rt007|rt010': 1.1,
  'rt008|rt010': 1.0, 'rt009|rt010': 1.1, 'rt010|rt011': 1.0,
  'rt001|rt010': 1.2, 'rt001|rt011': 1.2, 'rt003|rt011': 1.0,
  'rt004|rt011': 1.05, 'rt005|rt011': 1.0, 'rt008|rt011': 1.25,
  
  'rt001': 1.0, 'rt002': 0.7, 'rt003': 0.6, 'rt004': 0.85, 'rt005': 0.65, 
  'rt006': 0.80, 'rt007': 0.60, 'rt008': 0.55, 'rt009': 0.75, 'rt010': 0.60, 'rt011': 0.85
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
    ? `Strong corroboration: ${bestPair[0].toUpperCase()} and ${bestPair[1].toUpperCase()} provide independent structural indicators requiring analyst review.`
    : bestPairScore < 1.0
      ? `Weak corroboration: ${bestPair[0].toUpperCase()} and ${bestPair[1].toUpperCase()} frequently co-occur in legitimate operations (suppressed).`
      : `Multiple distinct anomalies detected.`;
  
  return { score: finalScore, triggeredRules, explanation: expl };
}

// ============================================================================
// PHASE 4: HIERARCHICAL ESCALATION
// ============================================================================


function applyPrecisionGovernance(node, adjustedScores, profiles, trustedEntities, context = {}) {
  const profile = profiles.get(node.id) || {};
  const adjusted = { ...adjustedScores };
  const notes = [];
  const edges = context.edges || [];
  const rulesBefore = Object.keys(adjusted);
  const strongRules = new Set(["rt001", "rt005", "rt006", "rt008", "rt009", "rt011"]);
  const hasStrong = () => Object.keys(adjusted).some(r => strongRules.has(r));
  const operational = isOperationalEntity(node.id, profile) || trustedEntities.has(node.id);

  // Rules that claim direct transaction behavior must carry row lineage.
  ["rt001", "rt003", "rt004", "rt005", "rt006", "rt008", "rt009", "rt011"].forEach(rule => {
    if (adjusted[rule] && !hasDirectEvidence(adjusted[rule])) {
      notes.push({ rule: rule.toUpperCase(), reason: `${rule.toUpperCase()} removed: no direct source-row evidence lineage.` });
      delete adjusted[rule];
    }
  });

  // RT-002 is noisy by design. It must never become an independent severe finding
  // just because RT-005/RT-007 are present; that caused direct-evidence bloat in tests.
  // Keep RT-002 only when corroborated by a hard transactional typology.
  if (adjusted.rt002) {
    const hasHardCorroboration = !!(adjusted.rt001 || adjusted.rt003 || adjusted.rt004 || adjusted.rt006 || adjusted.rt008 || adjusted.rt009 || adjusted.rt011);
    if (operational && !hasHardCorroboration) {
      notes.push({ rule: "RT002", reason: "Operational AGENT/TILL/corporate-style hub suppressed: high degree alone is not suspicious in institutional data." });
      delete adjusted.rt002;
    } else if (!hasHardCorroboration) {
      notes.push({ rule: "RT002", reason: "RT-002 retained as hub context only; no hard transactional typology corroborated it." });
      delete adjusted.rt002;
    }
  }

  // RT-005 must prove material same-money movement. Sub-500K conduit evidence is
  // allowed only as supporting evidence when a hard rule already exists; otherwise
  // it bloats reports with low-value pipe rows.
  if (adjusted.rt005) {
    const hasHardCorroboration = !!(adjusted.rt001 || adjusted.rt003 || adjusted.rt004 || adjusted.rt006 || adjusted.rt008 || adjusted.rt009 || adjusted.rt011);
    const material = Number(adjusted.rt005.passAmount || 0);
    const preservation = Number(adjusted.rt005.amountPreservation || 0);
    if (preservation < ENGINE_CONFIG.RT005_PT_RATIO || (!hasHardCorroboration && material < 500000)) {
      notes.push({ rule: "RT005", reason: `RT-005 suppressed as independent finding: preservation/materiality threshold not met for severe pass-through evidence (${Math.round(preservation*100)}%, KES ${Math.round(material).toLocaleString()}).` });
      delete adjusted.rt005;
    }
  }

  // RT-007 community topology is context only unless deterministic direct evidence exists.
  if (adjusted.rt007 && !hasStrong()) {
    notes.push({ rule: "RT007", reason: "Dense community suppressed as standalone context; no independent direct evidence overlapped." });
    delete adjusted.rt007;
  }

  // RT-010 bridge centrality is a gap-filler and must not punish legitimate bridge roles.
  if (adjusted.rt010) {
    if (operational && !hasStrong()) {
      notes.push({ rule: "RT010", reason: "Operational bridge role suppressed: AGENT/TILL/corporate nodes are naturally central." });
      delete adjusted.rt010;
    } else if (!hasStrong()) {
      adjusted.rt010.conf = Math.min(adjusted.rt010.conf, 0.59);
      adjusted.rt010.severityCandidate = "MEDIUM";
      notes.push({ rule: "RT010", reason: "RT-010 standalone capped below critical; centrality is not proof without transactional corroboration." });
    }
  }

  // RT-003 pair bursts alone should remain medium unless the direct burst is material and threshold-proximate.
  if (adjusted.rt003 && !adjusted.rt008 && !adjusted.rt005 && !adjusted.rt004) {
    const total = uniqueInts(adjusted.rt003.edgeIndices || []).reduce((s, idx) => s + (edges[idx]?.amount || 0), 0);
    if (total < 1000000) {
      adjusted.rt003.conf = Math.min(adjusted.rt003.conf, 0.58);
      adjusted.rt003.severityCandidate = "MEDIUM";
      notes.push({ rule: "RT003", reason: "Velocity burst capped: materiality/threshold corroboration insufficient for severe finding." });
    }
  }

  // Unknown sparse profiles require corroboration before high severity.
  if ((profile.archetype === "unknown" || !profile.archetype) && (profile.dataQuality || 0) < 0.35 && Object.keys(adjusted).length === 1) {
    const r = Object.keys(adjusted)[0];
    adjusted[r].conf = Math.min(adjusted[r].conf, 0.49);
    notes.push({ rule: r.toUpperCase(), reason: "Sparse unknown profile capped to review-level until corroborated." });
  }

  const precisionEvidence = Object.entries(adjusted).map(([rule, scoreObj]) => evidenceSchema(rule, node.id, scoreObj, edges, notes.filter(n => n.rule === rule.toUpperCase()).map(n => n.reason), []));
  return { adjusted, notes, precisionEvidence, removedRules: rulesBefore.filter(r => !adjusted[r]) };
}

function computeSeverityCapFromEvidence(adjustedScores, triggeredRules, profile) {
  if (!triggeredRules.length) return "CLEAN";
  const deterministic = triggeredRules.filter(r => r !== "stat");
  if (deterministic.length === 0) return "MONITORING";
  if (deterministic.length === 1) {
    const r = deterministic[0];
    const obj = adjustedScores[r];
    if (r === "rt002") return "MEDIUM";
    if (r === "rt003") return obj?.aggregate >= 1000000 ? "HIGH" : "MEDIUM";
    if (r === "rt007") return "MEDIUM";
    if (r === "rt010") return "HIGH";
    if (r === "rt001") {
      if (obj?.ringSize === 2 && !obj?.precise) return "LOW";
      if (obj?.ringSize === 2 && ((obj?.timeSpan ?? Infinity) > 4 * 3600000 || (obj?.amountConsistency || 0) < 0.85)) return "MEDIUM";
      return obj?.severityCandidate || "HIGH";
    }
    return obj?.severityCandidate || "HIGH";
  }
  if (triggeredRules.includes("rt002") && triggeredRules.every(r => ["rt002", "rt007", "rt010"].includes(r))) return "MEDIUM";
  return "CRITICAL";
}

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

  // Edge reputation is represented as RT-011 when lineage exists. Keep this as a tiny legacy fallback only.
  if (edgeRepRisk > 0 && !triggeredRules.includes('rt011') && certainty > 0.2) {
    certainty = Math.min(1.0, certainty * (1 + edgeRepRisk * 0.15));
  }
  
  let severity = "CLEAN";
  let escalationPath = [];
  
  if (certainty >= 0.80 && (triggeredRules.includes('rt001') || triggeredRules.includes('rt011') || edgeRepRisk > 0.5) && triggeredRules.length >= 2) {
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
      severity = 'MONITORING';
      escalationPath = ['statistical-watchlist'];
  }

  const evidenceCap = computeSeverityCapFromEvidence(adjustedScores, triggeredRules, profile);
  const cappedSeverity = capSeverity(severity, evidenceCap);
  if (cappedSeverity !== severity) {
    severity = cappedSeverity;
    escalationPath = [...new Set([...(escalationPath || []), 'precision-governance-cap'])];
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
      byNode.set(nodeId, { risk: rep.score, motifs: [...rep.motifs], edgeIndices: [...(rep.edgeIndices || [])] });
    } else if (rep.score === current.risk) {
      current.motifs.push(...rep.motifs);
      current.edgeIndices.push(...(rep.edgeIndices || []));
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
  const hasPreciseTime = txs.some(tx => tx.hasTimePrecision === true);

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
  let rawStatCandidateCount = 0;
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
      if (z >= ENGINE_CONFIG.STAT_Z_THRESHOLD && !trustedEntities.has(id)) { rawStatCandidateCount++; zScores.set(id, z); }
    });
  });

  // v6.3 Institutional calibration: pure statistical anomalies are a capped watchlist.
  // They are useful for analyst triage, but must not explode the flagged-account count
  // on enterprise graphs where thousands of ordinary customers can sit above a weak peer baseline.
  if (zScores.size > ENGINE_CONFIG.STAT_MAX_WATCHLIST_NODES) {
    const capped = [...zScores.entries()]
      .map(([id, z]) => {
        const node = nodeById.get(id);
        return { id, z, vol: (node?.totalIn || 0) + (node?.totalOut || 0) };
      })
      .filter(x => x.vol >= (ENGINE_CONFIG.STAT_MIN_WATCHLIST_VOLUME || 0))
      .sort((a, b) => (b.z - a.z) || (b.vol - a.vol))
      .slice(0, ENGINE_CONFIG.STAT_MAX_WATCHLIST_NODES);
    zScores.clear();
    capped.forEach(x => zScores.set(x.id, x.z));
  }

  // Phase 1c: Edge Reputation
  emitProgress("Scoring edge reputation");
  const edgeRep = computeEdgeReputation(txs);
  const edgeRiskByNode = buildEdgeRiskByNode(edges, edgeRep);

  // Phase 2: Raw Detectors (deterministic order)
  emitProgress("Running RT-001 to RT-009 detectors");
  // detectRT001 now returns { cycleConfidence, cycleInstances } — destructure to keep rRT001 as the Map
  const rt001Result  = detectRT001(nodes, edges);
  const rRT001       = rt001Result.cycleConfidence; // Map<nodeId, {conf,expl,edgeIndices}>
  const rRT002 = detectRT002(nodes, edges, profiles, trustedEntities);
  const rt003Result = hasPreciseTime ? detectRT003(txs) : { confMap: new Map(), pairs: [] };
  const rRT003 = rt003Result.confMap;
  const rRT004 = detectRT004(nodes, edges, profiles, rRT003);
  const rRT005 = detectRT005(nodes, profiles, edges);
  const rRT006 = detectRT006(nodes, profiles, edges);
  const rt007Result = detectRT007(nodes, edges, profiles, trustedEntities);
  const rRT007 = rt007Result.confMap;
  const rt008Result = detectRT008(txs, trustedEntities);
  const rRT008 = rt008Result.confMap;
  const cycleNodeSet = new Set();
  rRT001.forEach((_, nodeId) => cycleNodeSet.add(nodeId));
  const rRT009 = hasPreciseTime ? detectRT009(nodes, edges, cycleNodeSet) : new Map();

  const preRT010Flagged = new Set([
    ...rRT001.keys(), ...rRT002.keys(), ...rRT003.keys(), ...rRT004.keys(),
    ...rRT005.keys(), ...rRT006.keys(), ...rRT007.keys(), ...rRT008.keys(),
    ...rRT009.keys()
  ]);

  emitProgress("Running RT-010 betweenness centrality");
  const rRT010 = detectRT010(nodes, edges, trustedEntities, preRT010Flagged);

  // Synthesis Loop
  emitProgress("Synthesizing results");
  const traces = [];
  const results = {};
  const precisionFindings = [];

  nodes.forEach(node => {
    // IMPORTANT: trusted entities are NOT skipped here.
    // A whitelisted entity inside a ring, scatter, or cascade must still be detected.
    // applySuppression() zeros only RT-002 and RT-005 for trusted entities;
    // all primary fraud patterns (RT-001, RT-006, RT-008, RT-009) survive.
    const edgeRisk = edgeRiskByNode.get(node.id);
    const edgeRepRisk = edgeRisk?.risk || 0;
    const nodeEdgeMotifs = edgeRisk?.motifs || [];
    const rawScores = {};
    if (edgeRisk && edgeRepRisk >= 0.4) {
      rawScores.rt011 = {
        conf: edgeRepRisk,
        expl: `Relationship-level risk motifs: ${[...new Set(nodeEdgeMotifs)].join(", ")}.`,
        edgeIndices: [...new Set(edgeRisk.edgeIndices || [])]
      };
    }
    if (rRT001.has(node.id)) rawScores.rt001 = rRT001.get(node.id);
    if (rRT002.has(node.id)) {
      const rt002Obj = rRT002.get(node.id);
      const rt002Edges = (rt002Obj.edgeIndices || []).map(i => edges[i]).filter(Boolean);
      const hubOnlyInsideRing = rRT001.has(node.id) && rt002Edges.length > 0 && rt002Edges.every(e => rRT001.has(e.source) && rRT001.has(e.target));
      if (!hubOnlyInsideRing) rawScores.rt002 = rt002Obj;
    }
    if (rRT003.has(node.id)) rawScores.rt003 = rRT003.get(node.id);
    if (rRT004.has(node.id)) rawScores.rt004 = rRT004.get(node.id);
    if (rRT005.has(node.id)) {
      const rt005Obj = rRT005.get(node.id);
      const rt001Obj = rRT001.get(node.id);
      const rt006Obj = rRT006.get(node.id);
      const overlapWithRing = rt001Obj ? edgeOverlapRatio(rt005Obj.edgeIndices || [], rt001Obj.edgeIndices || []) : 0;
      const overlapWithScatter = rt006Obj ? edgeOverlapRatio(rt005Obj.edgeIndices || [], rt006Obj.edgeIndices || []) : 0;
      const rt005Edges = (rt005Obj.edgeIndices || []).map(i => edges[i]).filter(Boolean);
      const allInsideRing = rRT001.has(node.id) && rt005Edges.length > 0 && rt005Edges.every(e => rRT001.has(e.source) && rRT001.has(e.target));
      // If pass-through is just the same evidence as RT-001 or RT-006, retain it only as a supporting trait.
      if (overlapWithRing >= 0.70 || overlapWithScatter >= 0.70 || allInsideRing) {
        // supporting trait only; do not create independent RT-005 finding
      } else {
        rawScores.rt005 = rt005Obj;
      }
    }
    if (rRT006.has(node.id)) rawScores.rt006 = rRT006.get(node.id);
    const hasPrimarySignalBeforeCommunity = rRT001.has(node.id) || rRT003.has(node.id) || rRT004.has(node.id) || rRT005.has(node.id) || rRT006.has(node.id) || rRT008.has(node.id) || rRT009.has(node.id) || zScores.has(node.id) || edgeRepRisk > 0;
    if (rRT007.has(node.id) && hasPrimarySignalBeforeCommunity) rawScores.rt007 = rRT007.get(node.id);
    if (rRT008.has(node.id)) rawScores.rt008 = rRT008.get(node.id);
    if (rRT009.has(node.id)) rawScores.rt009 = rRT009.get(node.id);
    if (rRT010.has(node.id)) rawScores.rt010 = rRT010.get(node.id);

    const { adjusted: suppressedAdjusted, details: suppressedAlertsBase } = applySuppression(node.id, rawScores, profiles, trustedEntities);
    const governance = applyPrecisionGovernance(node, suppressedAdjusted, profiles, trustedEntities, { edges });
    const adjusted = governance.adjusted;
    const suppressedAlerts = [...suppressedAlertsBase, ...governance.notes];
    precisionFindings.push(...governance.precisionEvidence);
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
      if (edgeRepRisk > 0 && !adjusted.rt011) {
        ruleAnalysis.push({ rule: "EDGE_RISK", adjustedScore: roundTo(edgeRepRisk, 2), explanation: `Pairwise motifs: ${[...new Set(nodeEdgeMotifs)].join(", ")}`, edgeIndices: [...new Set(edgeRisk?.edgeIndices || [])] });
      }
      if (zScores.has(node.id) && ruleAnalysis.length === 0) {
        const z = zScores.get(node.id);
        ruleAnalysis.push({ rule: "STAT", adjustedScore: roundTo(Math.min(1, Math.abs(z) / ENGINE_CONFIG.STAT_ESCALATION_Z), 2), explanation: `Peer-group statistical outlier (Z-score ${z}).`, edgeIndices: [] });
      }
      const topEvidence = ruleAnalysis.sort((a,b) => b.adjustedScore - a.adjustedScore).slice(0, 3);
      const ruleLabels = { RT001:'circular ring', RT002:'aggregator hub', RT003:'velocity structuring', RT004:'agent collusion', RT005:'pass-through pipe', RT006:'scatter attack', RT007:'dense community', RT008:'sub-threshold aggregate', RT009:'temporal cascade', RT010:'bridge/coordinator centrality', RT011:'relationship risk memory', STAT:'statistical anomaly', EDGE_RISK:'suspicious patterns' };
      const topRuleNames = topEvidence.slice(0, 2).map(e => ruleLabels[e.rule] || e.rule).join(' and ') || 'statistical anomaly';
      const archetypeLabel = profile.archetype.replace(/_/g, ' ');
      const mutantPrefix = profile.isTemporalMutant ? 'Sleeper account — ' : '';
      const executiveSummary = `${mutantPrefix}${archetypeLabel} shows indicators consistent with ${topRuleNames} (${certParams.severity}, ${Math.round(certParams.certainty * 100)}%).`;
      let narrative = `Account exhibits ${archetypeLabel} behavior with structural anomalies.`;
      if (profile.isTemporalMutant) narrative = `Behavioral Mutation: entity shifted patterns. ${narrative}`;
      if (edgeRepRisk > 0.5) narrative += ` High-risk relationship memory (${[...new Set(nodeEdgeMotifs)].join(", ")}).`;
      if (certParams.severity === 'CRITICAL') narrative = `CRITICAL: ${narrative} Multiple overlapping indicators observed; analyst review and external corroboration required.`;

      // Chronological Narrative: resolve ALL edgeIndices from triggered rules into timestamped story
      const allEdgeIdx = new Set();
      ruleAnalysis.forEach(ra => (ra.edgeIndices || []).forEach(idx => allEdgeIdx.add(idx)));
      const chronology = [...allEdgeIdx]
        .map(idx => edges[idx])
        .filter(e => e && e.ts != null)
        .sort((a, b) => a.ts - b.ts)
        .map(e => {
          const d = new Date(e.ts);
          const dateStr = `${d.getUTCFullYear()}-${String(d.getUTCMonth()+1).padStart(2,'0')}-${String(d.getUTCDate()).padStart(2,'0')}`;
          const timeStr = `${String(d.getUTCHours()).padStart(2,'0')}:${String(d.getUTCMinutes()).padStart(2,'0')} UTC`;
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

  const profileSummaries = new Map();
  profiles.forEach((profile, id) => {
    profileSummaries.set(id, {
      archetype: profile.archetype,
      archetypeScore: roundTo(profile.archetypeScore || 0, 4),
      neighborLegitimacyScore: roundTo(profile.neighborLegitimacyScore || 0, 4),
      dataQuality: roundTo(profile.dataQuality || 0, 4),
      probabilities: profile.probabilities || {}
    });
  });

  const pats = {
    results, traces, precisionFindings, hasPreciseTime, hasSufficientVariance, zScores, profiles: profileSummaries,
    cycles: new Set(), hubs: new Set(), velocityNodes: new Set(),
    collusionNodes: new Set(), passthroughNodes: new Set(),
    scatterNodes: new Set(), denseNodes: new Set(), rt008Nodes: new Set(),
    rt010Nodes: new Set(),  // bridge/coordinator nodes (betweenness centrality)
    edgeRiskNodes: new Set(), // RT-011 relationship-risk memory
    zScoreEscalations: new Set(), zScoreAnomalies: new Set(),
    velocityPairs: rt003Result.pairs, denseCommunities: rt007Result.communities,
    rt008Pairs: rt008Result.pairs,
    // Cycle instance metadata (from anti-hallucination top-K selection)
    cycleInstances: rt001Result.cycleInstances || [],
    statMeta: { peerGroupCount: peerGroups.size, zScoreCount: zScores.size, rawStatCandidateCount, statBaselineUnstable: nodes.length > 0 && rawStatCandidateCount / nodes.length > (ENGINE_CONFIG.STAT_UNSTABLE_BASELINE_FRACTION || 0.05) }
  };
  zScores.forEach((z, nodeId) => {
    pats.zScoreAnomalies.add(nodeId);
    if (z >= ENGINE_CONFIG.STAT_ESCALATION_Z) pats.zScoreEscalations.add(nodeId);
  });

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
          if (rule === 'rt010') pats.rt010Nodes.add(t.nodeId);
          if (rule === 'rt011') pats.edgeRiskNodes.add(t.nodeId);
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
        const sessionWindow = Math.max(300000, Math.min(Number(ENGINE_CONFIG.RT003_VELOCITY_WINDOW_MS) || 7200000, 7200000));
        ENGINE_CONFIG.RT003_WINDOWS = [
          { ms: 300000, minCount: 3,  weight: 1.00 },
          { ms: 1800000, minCount: 5,  weight: 0.75 },
          { ms: sessionWindow, minCount: 8,  weight: 0.50 },
          { ms: 86400000, minCount: 15, weight: 0.25 }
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
        txs[i].hasTimePrecision = hasTimestampTimeComponent(txs[i].timestamp);
        const parsed = new Date(txs[i].timestamp).getTime();
        txs[i].ts = Number.isFinite(parsed) ? parsed : null;
      } else {
        txs[i].hasTimePrecision = false;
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
        precisionFindings: pats.precisionFindings || [],
        hasPreciseTime: pats.hasPreciseTime,
        hasSufficientVariance: pats.hasSufficientVariance,
        zScores: [...pats.zScores.entries()],
        profiles: [...pats.profiles.entries()],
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
        edgeRiskNodes: [...pats.edgeRiskNodes],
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