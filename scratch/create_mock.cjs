const fs = require('fs');
let workerCode = fs.readFileSync('public/graphWorker.js', 'utf8');

const wrapper = `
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
  ${workerCode}
  
  async function runTest(payload) {
    return new Promise((resolve, reject) => {
      resolveCurrent = resolve;
      rejectCurrent = reject;
      self.onmessage({ data: payload });
    });
  }
  
  module.exports = { runTest };
`;

fs.writeFileSync('scratch/worker_mock.cjs', wrapper);
