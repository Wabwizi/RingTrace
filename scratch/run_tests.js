const fs = require('fs');

let workerCode = fs.readFileSync('public/graphWorker.js', 'utf8');
// Mock self.onmessage and postMessage
workerCode = workerCode.replace('self.onmessage = async function(e) {', 'async function runTest(payload) {');
workerCode = workerCode.replace('self.postMessage({ type: \'COMPLETE\', payload: results });', 'return results;');
workerCode = workerCode.replace('self.postMessage({ type: \'ERROR\', payload: error.message });', 'throw error;');

const script = `
${workerCode}

async function executeTests() {
  console.log("=== TEST 2: Date-only Timestamp ===");
  const txsDate = [
    { sender: 'A', receiver: 'B', amount: 1000, timestamp: '2025-01-01', id: 'tx1', ts: new Date('2025-01-01').getTime() },
    { sender: 'B', receiver: 'C', amount: 1000, timestamp: '2025-01-01', id: 'tx2', ts: new Date('2025-01-01').getTime() },
    { sender: 'C', receiver: 'A', amount: 1000, timestamp: '2025-01-01', id: 'tx3', ts: new Date('2025-01-01').getTime() }
  ];
  const resDate = await runTest({ txs: txsDate, engineConfig: { RT003_VELOCITY_WINDOW_MS: 300000, RT006_SCATTER_LUMP: 500000, RT008_30_DAY_MIN_VOL: 800000, STAT_Z_THRESHOLD: 3.0 }, trustedEntities: [] });
  
  console.log("RT-003 fired? (Expected: false):", resDate.velocityNodes.size > 0);
  console.log("RT-001 temporal bonus? (Expected: no bonus due to hasPreciseTime=false):", resDate.hasPreciseTime === false);
  
  console.log("\\n=== TEST 3: RT-010 Bridge Test ===");
  const txsBridge = [
    // Cluster 1
    { sender: 'X1', receiver: 'H1', amount: 500, ts: 1000 },
    { sender: 'X2', receiver: 'H1', amount: 500, ts: 1000 },
    { sender: 'X3', receiver: 'H1', amount: 500, ts: 1000 },
    { sender: 'X4', receiver: 'H1', amount: 500, ts: 1000 },
    { sender: 'X5', receiver: 'H1', amount: 500, ts: 1000 },
    // Bridge
    { sender: 'H1', receiver: 'BRIDGE', amount: 1500, ts: 1100 },
    { sender: 'BRIDGE', receiver: 'H2', amount: 1500, ts: 1200 },
    // Cluster 2
    { sender: 'H2', receiver: 'Y1', amount: 500, ts: 1300 },
    { sender: 'H2', receiver: 'Y2', amount: 500, ts: 1300 },
    { sender: 'H2', receiver: 'Y3', amount: 500, ts: 1300 },
    { sender: 'H2', receiver: 'Y4', amount: 500, ts: 1300 },
    { sender: 'H2', receiver: 'Y5', amount: 500, ts: 1300 }
  ];
  const resBridge = await runTest({ txs: txsBridge, engineConfig: { RT003_VELOCITY_WINDOW_MS: 300000, RT006_SCATTER_LUMP: 500000, RT008_30_DAY_MIN_VOL: 800000, STAT_Z_THRESHOLD: 3.0 }, trustedEntities: [] });
  console.log("BRIDGE is RT-010?:", resBridge.rt010Nodes.has('BRIDGE'));
  if (resBridge.rt010Nodes.has('BRIDGE')) {
     const bTrace = resBridge.results['BRIDGE'];
     console.log("BRIDGE RT-010 confidence:", bTrace?.ruleAnalysis?.find(r=>r.rule==='RT-010')?.adjustedScore);
  }

  console.log("\\n=== TEST 4: Merchant False Positive Test ===");
  const txsMerchant = [];
  for (let i = 0; i < 50; i++) {
    txsMerchant.push({ sender: 'CUST'+i, receiver: 'MERCHANT', amount: 150 + Math.random()*50, ts: 1000 + i*1000 });
  }
  txsMerchant.push({ sender: 'MERCHANT', receiver: 'SUPPLIER', amount: 8000, ts: 20000000 });
  const resMerchant = await runTest({ txs: txsMerchant, engineConfig: { RT003_VELOCITY_WINDOW_MS: 300000, RT006_SCATTER_LUMP: 500000, RT008_30_DAY_MIN_VOL: 800000, STAT_Z_THRESHOLD: 3.0 }, trustedEntities: [] });
  
  const merchProfile = resMerchant.profiles.get('MERCHANT');
  console.log("MERCHANT archetype:", merchProfile?.archetype);
  const mTrace = resMerchant.results['MERCHANT'];
  const rt002Conf = mTrace?.ruleAnalysis?.find(r=>r.rule==='RT-002')?.adjustedScore;
  console.log("RT-002 suppressed for merchant? (Expected low):", rt002Conf);
}

executeTests().catch(console.error);
\`;
fs.writeFileSync('scratch/run_tests_exec.js', script);
