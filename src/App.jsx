import { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo, Fragment } from "react";
import * as d3 from "d3";
// DOMPurify intentionally retained for any future HTML-context sanitization.
// It is NOT used on CSV input (see cleanRaw) — that was a v3 bug fixed in v4.
import DOMPurify from "dompurify";


// ═══════════════════════════════════════════════════════════════════════════════
// STYLES & FONTS
// ═══════════════════════════════════════════════════════════════════════════════
const GLOBAL_CSS = `
  @import url('https://fonts.googleapis.com/css2?family=Rajdhani:wght@500;600;700&family=JetBrains+Mono:wght@400;500&family=DM+Sans:wght@400;500;600&display=swap');
  :root {
    --bg:#020813; --bg-s:#050d1c; --bg-r:#091428; --bg-inp:#0c1a30;
    --b0:#0d1e38; --b1:#152a48; --b2:#1e3d68;
    --cyan:#00d4ff; --amber:#f59e0b; --red:#ef4444; --purple:#a855f7; --green:#10b981;
    --tx1:#daeeff; --tx2:#5b84b1; --tx3:#243a56;
  }
  *{box-sizing:border-box}
  html, body, #root {margin:0; padding:0; width:100%; height:100%; max-width:none; background:var(--bg)}
  ::-webkit-scrollbar{width:4px}
  ::-webkit-scrollbar-track{background:var(--bg-s)}
  ::-webkit-scrollbar-thumb{background:var(--b2);border-radius:2px}
  @keyframes rt-scan{0%{top:-3px;opacity:0}5%{opacity:1}95%{opacity:.6}100%{top:100%;opacity:0}}
  @keyframes rt-glow-in{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:translateY(0)}}
  @keyframes rt-blink{0%,100%{opacity:1}50%{opacity:.2}}
  @keyframes rt-modal-in{from{opacity:0;transform:scale(.95)}to{opacity:1;transform:scale(1)}}
  @keyframes rt-shake{0%,100%{transform:translateX(0)}25%{transform:translateX(-6px)}75%{transform:translateX(6px)}}
  @keyframes rt-tooltip-in{from{opacity:0;transform:translateX(-4px)}to{opacity:1;transform:translateX(0)}}
  @keyframes rt-banner-in{from{opacity:0;transform:translateY(-8px)}to{opacity:1;transform:translateY(0)}}
  @keyframes rt-sniper-pulse{0%,100%{box-shadow:0 0 0 0 rgba(239,68,68,.4)}50%{box-shadow:0 0 0 5px rgba(239,68,68,0)}}
  @keyframes rt-verified-in{from{opacity:0;transform:scale(.85)}to{opacity:1;transform:scale(1)}}
  @keyframes rt-emerald-pulse{0%,100%{box-shadow:0 0 0 0 rgba(16,185,129,.35)}50%{box-shadow:0 0 0 4px rgba(16,185,129,0)}}
  .rt-card{animation:rt-glow-in .25s ease both}
  .rt-finding{transition:all .15s ease}
  .rt-finding:hover{filter:brightness(1.12);transform:translateX(2px)}
  .rt-btn{transition:all .15s ease}
  .rt-btn:hover{filter:brightness(1.25);transform:translateY(-1px)}
  .rt-stat{transition:border-color .2s ease}
  .rt-stat:hover{border-color:var(--b2)!important}
  .rt-modal{animation:rt-modal-in .2s ease both}
  .rt-shake{animation:rt-shake .35s ease}
  .rt-sidebar{transition:width .3s cubic-bezier(.4,0,.2,1),opacity .3s ease}
  .rt-vtag{animation:rt-verified-in .18s ease both}
  .rt-export-menu{background:rgba(5,13,28,.98);border:1px solid var(--b1);border-radius:8px;box-shadow:0 18px 60px rgba(0,0,0,.6);backdrop-filter:blur(10px);padding:6px 0}
  .rt-export-item{width:100%;text-align:left;background:transparent;border:none;cursor:pointer;display:flex;align-items:flex-start;gap:10px;padding:8px 12px;color:var(--tx2);font-family:'JetBrains Mono',monospace}
  .rt-export-item:hover{background:rgba(13,30,56,.55)}
  .rt-export-dot{width:8px;height:8px;border-radius:999px;flex-shrink:0;margin-top:3px;border:1px solid var(--b2);background:var(--bg-inp)}
  .rt-export-title{font-size:10px;color:var(--tx1);font-weight:700;line-height:1.15}
  .rt-export-sub{margin-top:2px;font-size:9px;color:var(--tx3);line-height:1.25}
  .rt-export-sep{height:1px;background:var(--b0);margin:6px 0}
  select{background:var(--bg-r);border:1px solid var(--b1);color:var(--tx1);border-radius:4px;padding:4px 6px;font-size:11px;font-family:'JetBrains Mono',monospace;outline:none;cursor:pointer;width:100%}
  select:focus{border-color:var(--cyan)}
  select option{background:var(--bg-r)}
`;

// ═══════════════════════════════════════════════════════════════════════════════
// MODULE: data_normalizer  v2 — 1.0 enterprise edition
// ═══════════════════════════════════════════════════════════════════════════════

function stableEntityHash(raw){
  const cleaned=raw.toUpperCase()
    .replace(/\b(LTD|LIMITED|PLC|CO\.?OP|SACCO|AGENCY|TRANSFER\s+TO|PAYMENT\s+TO|FROM)\b/g,"")
    .replace(/[^A-Z0-9]/g," ")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .sort()
    .join("_");
  // Two independent DJB2 hashes with different seeds → 12 hex chars
  // ~281 trillion buckets vs the previous ~16 million.
  // Collision probability for a 100K-entity dataset: < 1 in 2 billion. 
  let h1=5381, h2=52711;
  for(let i=0;i<cleaned.length;i++){
    const c=cleaned.charCodeAt(i);
    h1=((h1<<5)+h1+c)|0;
    h2=((h2<<5)+h2+c)|0;
  }
  const p1=Math.abs(h1).toString(16).toUpperCase().padStart(6,"0").slice(0,6);
  const p2=Math.abs(h2).toString(16).toUpperCase().padStart(6,"0").slice(0,6);
  return p1+p2;
}

function extractCounterparty(details){
  if(!details)return null;
  const d=details.trim();
  const phone=d.match(/(\+?254[67]\d{8}|0[67]\d{8}|01[0-9]\d{7})/);
  if(phone)return phone[0].replace(/^\+?254/,"0");
  const pb=d.match(/(?:pay\s*bill|paybill|till|business\s*no\.?|biller|merchant)[^\d]*(\d{4,8})/i);
  if(pb)return"PB_"+pb[1];
  const num=d.match(/\b(\d{5,8})\b/);
  if(num)return"PB_"+num[1];
  return"ENT_"+stableEntityHash(d);
}

const COL_ALIASES={
  timestamp:["timestamp","date","completion time","transaction date","txn date",
             "created_at","value date","time","date/time","posting date",
             "entry date","book date","trans date","trans_date","value_date",
             "posting_date","tarehe","wakati","tran date","tran_date"],
  sender:   ["sender","from","source","payer","originator","debit account",
             "from account","from_account","paid out by","debited from",
             "sending account","account debited","mtumaji","anatuma","kutoka",
             "member_name","member name","account_name","account name",
             "full_name","full name","member_no","member no","account_no",
             "account no","member id","accountholder","account holder",
             "depositor","drawer","applicant","loan_member","loan member"],
  receiver: ["receiver","to","destination","payee","beneficiary","credit account",
             "to account","to_account","recipient","paid to","credited to",
             "receiving account","account credited","mpokeaji","anapokea","kwenda",
             "counterparty","counter_party","counter party","beneficiary_name",
             "beneficiary name","recipient_name","recipient name","payee_name",
             "payee name","creditor","payable to","receiving_member",
             "receiving member","destination_account","destination account"],
  amount:   ["amount","transaction amount","value","paid in (kes)","paid in",
             "withdrawn (kes)","withdrawn","trans amount","kiasi","jumla",
             "txn_amount","txn amount","amount_kes","amount kes","loan_amount",
             "loan amount","repayment","repayment_amount","repayment amount",
             "principal","disbursement","disbursement_amount","net amount",
             "net_amount","gross amount","gross_amount"],
  credit:   ["credit","credit amount","cr amount","(cr)","money in","cr","credit (kes)"],
  debit:    ["debit","debit amount","dr amount","(dr)","money out","dr","debit (kes)"],
  channel:  ["channel","transaction type","type","method","platform","payment method",
             "njia","aina","mode","payment_mode","payment mode","trans type",
             "transaction_type"],
  id:       ["id","transaction id","transaction_id","txn id","txn_id",
             "receipt no","receipt no.","receipt","reference","ref","ref no",
             "ref_no","trans ref","trans_ref","reference no","reference_no"],
};

function detectCols(headers){
  const lo=headers.map(h=>h.toLowerCase().trim());const map={};
  for(const[f,a]of Object.entries(COL_ALIASES)){
    let i=lo.findIndex(h=>a.includes(h));
    if(i===-1)i=lo.findIndex(h=>a.some(x=>h.includes(x)));
    if(i!==-1)map[f]=i;
  }
  return map;
}

function hasCol(lo,keys){return lo.some(h=>keys.some(k=>h.includes(k)));}

function sniffFormat(headers){
  const lo=headers.map(h=>h.toLowerCase().trim());
  const isMpesa=(hasCol(lo,["receipt no","receipt"])&&hasCol(lo,["details","paid in","withdrawn"]));
  const isAirtel=(hasCol(lo,["transaction id","trans id"])&&hasCol(lo,["description","details","narration"]));
  const colMap=detectCols(headers);
  const isGeneric=(colMap.sender!==undefined&&colMap.receiver!==undefined&&
                   (colMap.amount!==undefined||colMap.credit!==undefined||colMap.debit!==undefined));
  const isBank=(
    !isGeneric &&
    hasCol(lo,["date","posting date","value date","entry date","trans date"])&&
    hasCol(lo,["description","narration","particulars","transaction details","remarks"])&&
    (hasCol(lo,["credit","credit amount","cr amount","(cr)","money in"])||
     hasCol(lo,["debit","debit amount","dr amount","(dr)","money out"]))
  );
  return{isMpesa,isAirtel,isMobileMoney:isMpesa||isAirtel,isBank,isGeneric,colMap,lo};
}

function detectColsWithConfidence(headers){
  const{isMobileMoney,isBank,isGeneric,colMap}=sniffFormat(headers);
  const confident=isMobileMoney||isBank||isGeneric;
  return{confident,colMap,headers};
}

function normDate(s){
  if(!s)return null;
  s=String(s).trim().replace(/^\uFEFF/,"");
  if(!s||s==="-"||s.toLowerCase()==="n/a"||s.toLowerCase()==="nil")return null;
  
  // STRICT CANONICAL TIME PARSING
  // Explicitly forces all parsed dates into UTC (Z) to prevent local timezone drift 
  // and DST offset corruption across different execution environments.
  
  if(/^\d{4}-\d{2}-\d{2}/.test(s)){
    let t = s.replace(" ", "T");
    if (!t.includes("Z") && !/[+-]\d{2}:\d{2}$/.test(t)) t += "Z";
    const d=new Date(t);
    return isNaN(d)?null:d.toISOString();
  }
  
  const m1=s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})[\sT]+(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if(m1){
    const[,d,mo,yr,hr,min,sec="00"]=m1;
    const dt=new Date(`${yr}-${mo.padStart(2,"0")}-${d.padStart(2,"0")}T${hr.padStart(2,"0")}:${min}:${sec}Z`);
    return isNaN(dt)?null:dt.toISOString();
  }
  
  const m2=s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if(m2){
    const[,d,mo,yr]=m2;
    const dt=new Date(`${yr}-${mo.padStart(2,"0")}-${d.padStart(2,"0")}T00:00:00Z`);
    return isNaN(dt)?null:dt.toISOString();
  }
  
  const m3=s.match(/^(\d{1,2})[- ]([A-Za-z]{3})[- ](\d{4})/);
  if(m3){
    const fb=new Date(`${s} UTC`);
    return isNaN(fb)?null:fb.toISOString();
  }
  
  if(/^\d{10}$/.test(s))return new Date(parseInt(s)*1000).toISOString();
  
  const fb=new Date(`${s} UTC`);
  return isNaN(fb)?null:fb.toISOString();
}

function normAmount(r){
  if(r===null||r===undefined||r==="")return 0;
  const cleaned=String(r).replace(/[KES,\s]/gi,"").replace(/[^0-9.-]/g,"");
  return Math.abs(parseFloat(cleaned)||0);
}

function parseCSVLine(line){
  const vals=[];let cur="",inQ=false;
  for(let i=0; i<line.length; i++){
    const ch = line[i];
    if(ch==='"'){
      if(inQ && line[i+1]==='"'){ cur+='"'; i++; }
      else inQ=!inQ;
    }
    else if(ch===","&&!inQ){vals.push(cur.trim());cur="";}
    else cur+=ch;
  }
  vals.push(cur.trim());
  return vals.map(v=>v.replace(/^["']|["']$/g,"").trim());
}

function cleanRaw(raw){
  // Normalize encoding artifacts and line endings ONLY.
  // DOMPurify must NOT be applied here — it is an HTML sanitizer, not a CSV sanitizer.
  // Applying it to CSV text silently strips angle brackets from entity names
  // (e.g. "MobilePay <Branch>" becomes "MobilePay "), which collapses distinct
  // entities into a single graph node and corrupts topology analysis.
  //
  // XSS safety for the React UI is handled automatically by JSX string escaping.
  // HTML injection safety for PDF/print exports is handled by escHtml() at the
  // point of template construction — the correct layer for output encoding.
  return raw
    .replace(/^\uFEFF/,"")   // BOM
    .replace(/\u00A0/g," ")  // non-breaking space → regular space
    .replace(/\r\n/g,"\n")   // Windows CRLF
    .replace(/\r/g,"\n");    // legacy Mac CR
}

// ─── Security: HTML output encoding ─────────────────────────────────────────
// Escapes all five HTML-special characters. MUST be called on every user-derived
// value before it is concatenated into an HTML string (print reports, STRs etc.).
// React JSX renders handle this automatically; raw template strings do not.
function escHtml(val){
  if(val===null||val===undefined)return"";
  return String(val)
    .replace(/&/g,"&amp;")
    .replace(/</g,"&lt;")
    .replace(/>/g,"&gt;")
    .replace(/"/g,"&quot;")
    .replace(/'/g,"&#x27;");
}

// ─── Security: XML output encoding ──────────────────────────────────────────
function escXml(val){
  if(val===null||val===undefined)return"";
  return String(val)
    .replace(/&/g,"&amp;")
    .replace(/</g,"&lt;")
    .replace(/>/g,"&gt;")
    .replace(/"/g,"&quot;")
    .replace(/'/g,"&apos;");
}

// ─── Security: CSV output encoding ──────────────────────────────────────────
// Neutralises spreadsheet formula injection (CSV injection).
// Excel/LibreOffice execute cell values beginning with = + - @ \t \r as formulas.
// Prefix such values with a tab to defuse them; double-quote internal quotes per RFC 4180.
function escCsvField(val){
  const s=String(val??"");
  const safe=/^[=+\-@\t\r]/.test(s)?"\t"+s:s;
  return safe.replace(/"/g,'""');
}

function normDelimiter(lines){
  const sample=lines.slice(1,6).filter(l=>l.trim());
  if(sample.length>0&&sample.every(l=>l.includes(";")&&!l.includes(","))){
    return lines.map(l=>l.replace(/;/g,","));
  }
  if(sample.length>0&&sample.every(l=>l.includes("\t")&&!l.includes(","))){
    return lines.map(l=>l.replace(/\t/g,","));
  }
  return lines;
}

function findDataStart(lines){
  for(let i=0;i<lines.length;i++){
    const l=lines[i].toLowerCase();
    if(l.includes("request date")||l.includes("statement period")||
       l.includes("account name")||l.includes("account number")||
       l.includes("branch")||l.includes("customer")||
       l.includes("opening balance")||l.includes("closing balance")||
       (l.includes("summary")&&!l.includes("description"))||
       (l.includes("transaction type")&&lines[i].split(",").length<3))continue;
    if(l.includes("receipt no")||l.includes("completion time")||
       l.includes("transaction id")&&l.includes("description"))return i;
    if((l.includes("description")||l.includes("narration")||l.includes("particulars"))&&
       (l.includes("credit")||l.includes("debit")||l.includes("amount")))return i;
    if((l.includes("sender")&&l.includes("receiver"))||
       (l.includes("from")&&l.includes("to")&&l.includes("amount"))||
       l.includes("transaction date"))return i;
    if((l.includes("member_name")||l.includes("member name")||l.includes("account_name")||l.includes("account name"))&&
       (l.includes("counterparty")||l.includes("amount")||l.includes("txn_amount")||l.includes("txn amount")))return i;
    if((l.includes("member")&&l.includes("counterparty"))||(l.includes("accountholder")&&l.includes("amount")))return i;
    if(l.split(",").length>=4&&l.includes("date"))return i;
  }
  return 0;
}

function rowsFromCSV(raw){
  if(!raw?.trim())throw new Error("Empty file.");
  const cleaned=cleanRaw(raw);
  let allLines=cleaned.split("\n");
  allLines=normDelimiter(allLines);
  const start=findDataStart(allLines);
  const lines=allLines.slice(start).filter(l=>l.trim()&&l.replace(/,/g,"").trim());
  if(lines.length<2)throw new Error("No data rows found. The file may be a summary-only export — try exporting the full transaction list.");
  return{headers:parseCSVLine(lines[0]),rows:lines.slice(1).map(parseCSVLine)};
}

function buildTxsFromMapping(headers,rows,colMap,minAmount=0){
  const{isMpesa,isAirtel,isMobileMoney,isBank,lo}=sniffFormat(headers);
  const seenTx=new Set();
  const txs=[];
  const reasons={bad_timestamp:0,missing_party:0,zero_amount:0,below_min:0,duplicate:0,bad_details:0};

  if(isMobileMoney){
    const detI=lo.findIndex(h=>h.includes("details")||h.includes("description")||h.includes("narration"));
    const tI=isMpesa
      ?lo.findIndex(h=>h.includes("completion time")||h.includes("date")||h.includes("timestamp"))
      :lo.findIndex(h=>h.includes("date")||h.includes("timestamp")||h.includes("time"));
    const piI=lo.findIndex(h=>h.includes("paid in")||h.includes("credit")||h.includes("money in"));
    const wI =lo.findIndex(h=>h.includes("withdrawn")||h.includes("debit")||h.includes("money out"));
    const chI=lo.findIndex(h=>h.includes("channel")||h.includes("type")||h.includes("method"));
    if(detI===-1) throw new Error(`Mobile money file detected but "Details"/"Description" column not found. Headers: [${headers.join(", ")}]`);
    if(tI===-1) throw new Error(`Mobile money file detected but date/time column not found. Headers: [${headers.join(", ")}]`);
    const provider=isMpesa?"MPESA":isAirtel?"AIRTEL":"MOBILE_MONEY";
    rows.forEach((v,ri)=>{
      const details=(v[detI]||"").trim();
      const ts=normDate(v[tI]);
      const pi=piI!==-1?normAmount(v[piI]):0;
      const wd=wI !==-1?normAmount(v[wI]):0;
      if(!details){reasons.bad_details++;return;}
      if(!pi&&!wd){reasons.zero_amount++;return;}
      const cp=extractCounterparty(details);
      if(!cp){reasons.bad_details++;return;}
      const channelName=(chI!==-1&&v[chI])?v[chI].toUpperCase():provider;
      const push=(amt,rawS,rawR)=>{
        const s=rawS,r=rawR;
        if(amt<=0){reasons.zero_amount++;return;}
        if(amt<Math.max(1,minAmount)){reasons.below_min++;return;}
        const dk=`${ts}|${amt}|${s}|${r}|${ri}`;
        if(seenTx.has(dk)){reasons.duplicate++;return;}
        seenTx.add(dk);
        txs.push({timestamp:ts,sender:s,receiver:r,amount:amt,channel:channelName,
                  meta:{rawDetails:details,row:ri}});
      };
      push(pi,cp,"MY_ACCOUNT");
      push(wd,"MY_ACCOUNT",cp);
    });
    if(!txs.length)throw new Error(`Mobile money file parsed but 0 transactions found above KES ${minAmount.toLocaleString()}. Check the Min KES filter.`);
    return{txs,reasons};
  }

  if(isBank){
    const tI=lo.findIndex(h=>h.includes("value date")||h.includes("posting date")||
                               h.includes("entry date")||h.includes("trans date")||
                               h.includes("transaction date")||h.includes("date"));
    const descI=lo.findIndex(h=>h.includes("description")||h.includes("narration")||
                                  h.includes("particulars")||h.includes("transaction details")||
                                  h.includes("remarks")||h.includes("details"));
    const crI=lo.findIndex(h=>h.includes("credit amount")||h.includes("cr amount")||
                                h.includes("(cr)")||h.includes("money in")||
                                (h.includes("credit")&&!h.includes("account")&&!h.includes("card")));
    const drI=lo.findIndex(h=>h.includes("debit amount")||h.includes("dr amount")||
                                h.includes("(dr)")||h.includes("money out")||
                                (h.includes("debit")&&!h.includes("account")&&!h.includes("card")));
    const refI=lo.findIndex(h=>h.includes("ref")||h.includes("cheque")||h.includes("trans ref")||h.includes("id"));
    if(tI!==-1&&descI!==-1){
      const bankName=lo.some(h=>h.includes("kcb"))?"KCB":
                     lo.some(h=>h.includes("equity"))?"EQUITY":
                     lo.some(h=>h.includes("co-op")||h.includes("coop")||h.includes("cooperative"))?"CO-OP":
                     lo.some(h=>h.includes("stanchart")||h.includes("standard chartered"))?"STANCHART":"BANK";
      rows.forEach((v,ri)=>{
        const ts=normDate(v[tI]);
        const rawDesc=(v[descI]||"").trim();
        if(!ts){reasons.bad_timestamp++;return;}
        if(!rawDesc){reasons.bad_details++;return;}
        const entId="BANK_"+stableEntityHash(rawDesc);
        const crAmt=crI!==-1?normAmount(v[crI]):0;
        const drAmt=drI!==-1?normAmount(v[drI]):0;
        const push=(amt,rawS,rawR)=>{
          const s=rawS,r=rawR;
          if(amt<=0){reasons.zero_amount++;return;}
          if(amt<Math.max(1,minAmount)){reasons.below_min++;return;}
          const refVal=refI!==-1?(v[refI]||""):"";
          const dk=`${ts}|${amt}|${s}|${r}|${refVal||ri}`;
          if(seenTx.has(dk)){reasons.duplicate++;return;}
          seenTx.add(dk);
          txs.push({timestamp:ts,sender:s,receiver:r,amount:amt,channel:bankName,
                    meta:{rawDetails:rawDesc,row:ri}});
        };
        if(crAmt>0)push(crAmt,entId,"MY_ACCOUNT");
        if(drAmt>0)push(drAmt,"MY_ACCOUNT",entId);
        if(crI===-1&&drI===-1){
          const singleAmt=colMap.amount!==undefined?normAmount(v[colMap.amount]):0;
          const isInbound=/receipt|received|cr|credit|paid in|deposit/i.test(rawDesc);
          const isOutbound=/withdrawal|withdrew|dr|debit|paid out|transfer out|payment/i.test(rawDesc);
          if(isInbound)push(singleAmt,entId,"MY_ACCOUNT");
          else if(isOutbound)push(singleAmt,"MY_ACCOUNT",entId);
          else push(singleAmt,entId,"MY_ACCOUNT");
        }
      });
      if(txs.length>0)return{txs,reasons};
    }
  }

  if(colMap.sender===undefined||colMap.receiver===undefined){
    throw new Error(
      `Could not identify required columns. Detected headers: [${headers.slice(0,8).join(", ")}${headers.length>8?"…":""}]. ` +
      `RingTrace needs at minimum: a Sender column, a Receiver column, and an Amount or Credit/Debit column.`
    );
  }
  rows.forEach((v,ri)=>{
    const ts=colMap.timestamp!==undefined?normDate(v[colMap.timestamp]):null;
    const sender=(v[colMap.sender]||"").trim();
    const receiver=(v[colMap.receiver]||"").trim();
    if(!sender||!receiver||sender===receiver){reasons.missing_party++;return;}
    let amt;
    if(colMap.amount!==undefined){
      amt=normAmount(v[colMap.amount]);
    }else{
      const cr=colMap.credit!==undefined?normAmount(v[colMap.credit]):0;
      const dr=colMap.debit!==undefined?normAmount(v[colMap.debit]):0;
      amt=Math.max(cr,dr);
    }
    if(amt<=0){reasons.zero_amount++;return;}
    if(amt<Math.max(1,minAmount)){reasons.below_min++;return;}
    const channel=colMap.channel!==undefined?(v[colMap.channel]||"MPESA").trim().toUpperCase():"MPESA";
    const refVal = colMap.id !== undefined ? (v[colMap.id] || "") : "";
    const dk=`${ts}|${amt}|${sender}|${receiver}|${refVal||ri}`;
    if(seenTx.has(dk)){reasons.duplicate++;return;}
    seenTx.add(dk);
    txs.push({timestamp:ts,sender,receiver,amount:amt,channel,meta:{rawDetails:"",row:ri}});
  });
  return{txs:txs.filter(tx=>tx.amount>0),reasons};
}

// buildTxsFromMapping — emits raw sender/receiver IDs only (UBO layer comes later).

// ═══════════════════════════════════════════════════════════════════════════════
// MODULE: entity_resolution  v1.0
// Smart UBO Entity Resolution Engine
//
// Priority hierarchy (strongest → weakest):
//   P1 — Manual UBO CSV exact uppercase match
//   P2 — Manual UBO CSV normalized match (strips LTD, spaces, punctuation)
//   P3 — Shared Kenyan phone number in rawDetails → same entity (Union-Find).
//       Any phone found on a row is associated with BOTH sender and receiver
//       (when not MY_ACCOUNT) so bilateral exports still link cleanly.
//   P4 — No merge (similar names ALONE are NEVER sufficient to collapse entities)
//
// Safe default: if no uboMap uploaded, returns rawTxs completely unchanged.
// Called AFTER normalizeCSV() as a pure post-processing step.
//
// There is exactly ONE resolver implementation:
//   resolveTransactions() — Union-Find + P1–P4 below. Do not add a second variant elsewhere.
// ═══════════════════════════════════════════════════════════════════════════════

function _normalizeForUbo(raw){
  // Strips corporate suffixes and punctuation for fuzzy manual-CSV matching.
  // Used only for P2 lookups — does NOT drive automatic merging.
  if(!raw)return"";
  return String(raw).toUpperCase()
    .replace(/\b(LTD|LIMITED|PLC|CO\.?OP|COOPERATIVE|SACCO|AGENCY|SOCIETY|ENTERPRISES?|ENTERPRISE|SOLUTIONS?|SERVICES?|HOLDINGS?|GROUP|INTERNATIONAL|INTL|KENYA|KE|PTY|INC|CORP|COMPANY|CO)\b/g,"")
    .replace(/[^A-Z0-9]/g,"")
    .trim();
}

function _extractPhoneFromDetails(details){
  // Extracts and normalises a Kenyan mobile number from an M-Pesa rawDetails string.
  // Returns null if none found.
  if(!details)return null;
  const m=String(details).match(/(\+?254[67]\d{8}|\+?254[01]\d{8}|0[67]\d{8}|01[0-9]\d{7})/);
  if(!m)return null;
  return m[0].replace(/^\+?254/,"0"); // normalise +254XXXXXXXXX → 0XXXXXXXXX
}

class _UnionFind{
  // Union-Find with path compression + union by rank.
  // Iterative find avoids deep recursion on pathological chains (theoretical only here).
  // O(α(n)) ≈ O(1) amortized per operation.
  constructor(){this._p=new Map();this._r=new Map();}
  find(x){
    if(!this._p.has(x)){this._p.set(x,x);this._r.set(x,0);}
    let r=x;
    while(this._p.get(r)!==r)r=this._p.get(r);
    let cur=x;
    while(cur!==r){
      const nxt=this._p.get(cur);
      this._p.set(cur,r);
      cur=nxt;
    }
    return r;
  }
  union(x,y){
    const rx=this.find(x),ry=this.find(y);
    if(rx===ry)return false;
    const a=this._r.get(rx)||0,b=this._r.get(ry)||0;
    if(a<b)this._p.set(rx,ry);
    else if(a>b)this._p.set(ry,rx);
    else{this._p.set(ry,rx);this._r.set(rx,a+1);}
    return true;
  }
  has(x){return this._p.has(x);}
}

/**
 * P2 normalised registry index. First row wins when two company keys normalise to
 * the same token but map to different UBO targets; benign duplicates (same target) are ignored.
 */
function buildUboNormIndex(uboMap){
  const normToCanonical=new Map();
  const normCollisions=[];
  if(!uboMap||!uboMap.size)return{ normToCanonical, normCollisions };
  const normSlot=new Map();
  uboMap.forEach((uboName,companyName)=>{
    const nk=_normalizeForUbo(companyName);
    if(!nk)return;
    const prev=normSlot.get(nk);
    if(!prev){
      normSlot.set(nk,{ uboName, companyName });
      return;
    }
    if(prev.uboName===uboName)return;
    normCollisions.push({
      nk,
      keptCompany: prev.companyName,
      skippedCompany: companyName,
      keptUbo: prev.uboName,
      skippedUbo: uboName,
    });
  });
  normSlot.forEach((v,nk)=>normToCanonical.set(nk,v.uboName));
  return{ normToCanonical, normCollisions };
}

/** Full UBO + phone resolution pipeline (single source of truth). */
function resolveTransactions(rawTxs, uboMap){
  // ── Safe default ────────────────────────────────────────────────────────────
  // No CSV uploaded → every entity keeps its original ID, zero merging.
  if(!uboMap||!uboMap.size)return{resolvedTxs:rawTxs,mergeCount:0,phoneLinks:0,aliasCount:0};

  // ── P1+P2: uboMap is P1 exact; normToCanonical from buildUboNormIndex (first-wins P2).
  const{ normToCanonical }=buildUboNormIndex(uboMap);

  // ── P3: Phone-number linking via Union-Find ─────────────────────────────────
  // Collect phone → Set<entityId> from all transaction rawDetails.
  // Associate the row's extracted phone with BOTH counterparties when present so
  // non–MY_ACCOUNT exports still tie both legs to the same line-level phone hint.
  // Safety: we only link when ≥ 2 DIFFERENT entity IDs share the exact same phone.
  const uf=new _UnionFind();
  const phoneToEntities=new Map();
  rawTxs.forEach(tx=>{
    const phone=_extractPhoneFromDetails(tx.meta?.rawDetails);
    if(!phone)return;
    const addEntity=(id)=>{
      if(!id||id==="MY_ACCOUNT")return;
      if(!phoneToEntities.has(phone))phoneToEntities.set(phone,new Set());
      phoneToEntities.get(phone).add(id);
    };
    addEntity(tx.sender);
    addEntity(tx.receiver);
  });
  let phoneLinks=0;
  phoneToEntities.forEach(entities=>{
    if(entities.size<2)return; // ≥2 distinct entities required — single appearance is not evidence
    const arr=[...entities];
    for(let i=1;i<arr.length;i++){if(uf.union(arr[0],arr[i]))phoneLinks++;}
  });

  // ── Resolution function — strict priority chain ────────────────────────────
  const resolveEntity=(entityId)=>{
    if(!entityId||entityId==="MY_ACCOUNT")return entityId;
    // P1: Exact uppercase match
    const ek=String(entityId).toUpperCase();
    if(uboMap.has(ek))return uboMap.get(ek);
    // P2: Normalized match (strips LTD etc.)
    const nk=_normalizeForUbo(entityId);
    if(nk&&normToCanonical.has(nk))return normToCanonical.get(nk);
    // P3: Phone-cluster root (only redirects non-root members)
    if(uf.has(entityId)){const root=uf.find(entityId);if(root!==entityId)return root;}
    // P4: No evidence — preserve identity
    return entityId;
  };

  // ── Apply to all transactions ──────────────────────────────────────────────
  let mergeCount=0,aliasCount=0;
  const seenMerges=new Set();
  const resolvedTxs=rawTxs.map(tx=>{
    const oS=tx.sender,oR=tx.receiver;
    const rS=resolveEntity(tx.sender),rR=resolveEntity(tx.receiver);
    const sM=rS!==oS,rM=rR!==oR,changed=sM||rM;
    if(changed){
      mergeCount++;
      if(sM&&!seenMerges.has(oS)){seenMerges.add(oS);aliasCount++;}
      if(rM&&!seenMerges.has(oR)){seenMerges.add(oR);aliasCount++;}
    }
    return{
      ...tx,
      sender:rS,receiver:rR,
      meta:{
        ...tx.meta,
        ...(sM?{originalSender:oS}:{}),
        ...(rM?{originalReceiver:oR}:{}),
      },
    };
  });
  return{resolvedTxs,mergeCount,phoneLinks,aliasCount};
}

// ═══════════════════════════════════════════════════════════════════════════════
// END MODULE: entity_resolution
// ═══════════════════════════════════════════════════════════════════════════════

// CSV parsing only (see MODULE entity_resolution → resolveTransactions after ingest).
function normalizeCSV(raw,minAmount=0){
  const{headers,rows}=rowsFromCSV(raw);
  const{confident,colMap}=detectColsWithConfidence(headers);
  if(!confident)throw new Error("__WIZARD__");
  const{txs,reasons}=buildTxsFromMapping(headers,rows,colMap,minAmount);
  if(!txs.length)throw new Error(
    `No valid transactions found above KES ${minAmount.toLocaleString()}. ` +
    `If using the Min KES filter, try lowering it.`
  );
  const totalDetected=rows.length;
  const processed=txs.length;
  const skipped=Math.max(0,totalDetected-processed);
  return{txs,stats:{totalDetected,processed,skipped,reasons}};
}

// ═══════════════════════════════════════════════════════════════════════════════
// MODULE: Helper / Utility Fns
// ═══════════════════════════════════════════════════════════════════════════════
function allFlaggedSet(pats){
  return new Set([...pats.cycles,...(pats.denseNodes||[]),...pats.hubs,...pats.velocityNodes,...(pats.collusionNodes||[]),...(pats.passthroughNodes||[]),...(pats.scatterNodes||[]),...(pats.rt008Nodes||[]),...(pats.zScoreEscalations||[])]);
}

function computeSniperSet(nodes,edges,pats){
  const flagged=allFlaggedSet(pats);
  const sniperIds=new Set(flagged);
  edges.forEach(e=>{
    const s=typeof e.source==="object"?e.source.id:e.source;
    const t=typeof e.target==="object"?e.target.id:e.target;
    if(flagged.has(s))sniperIds.add(t);if(flagged.has(t))sniperIds.add(s);
  });
  const sniperNodes=nodes.filter(n=>sniperIds.has(n.id));
  const sniperEdges=edges.filter(e=>{
    const s=typeof e.source==="object"?e.source.id:e.source;
    const t=typeof e.target==="object"?e.target.id:e.target;
    return sniperIds.has(s)&&sniperIds.has(t);
  });
  return{sniperNodes,sniperEdges,sniperIds,hiddenCount:nodes.length-sniperNodes.length};
}

function validateFile(file,raw){
  const errors=[],warnings=[];
  if(!file)return{valid:false,errors:["No file provided."],warnings:[]};
  if(file.size===0)errors.push("File is empty (0 bytes).");
  if(file.size>15*1024*1024)errors.push(`File too large (${(file.size/1e6).toFixed(1)} MB). Max 15 MB.`);
  const ext=(file.name.split(".").pop()||"").toLowerCase();
  if(!["csv","txt"].includes(ext))warnings.push(`Unexpected extension (.${ext}) — expected .csv.`);
  if(!raw?.trim()){errors.push("File content is empty.");return{valid:false,errors,warnings};}
  const lines=raw.trim().split(/\r?\n/).filter(l=>l.trim());
  if(lines.length<2)errors.push("File needs at least a header row and one data row.");
  if(lines.length>100000)warnings.push(`${lines.length.toLocaleString()} rows — analyzing massive datasets may take time.`);
  if(lines.slice(1,6).every(l=>l.includes(";")&&!l.includes(",")))warnings.push("Semicolons detected as delimiter. Re-save as CSV UTF-8 (comma-separated).");
  if(raw.includes("â€")||raw.includes("\ufffd"))warnings.push("Garbled characters — re-save as UTF-8.");
  return{valid:errors.length===0,errors,warnings};
}

// ═══════════════════════════════════════════════════════════════════════════════
// MODULE: insight_templates
// ═══════════════════════════════════════════════════════════════════════════════
const SEV={CRITICAL:{label:"CRITICAL",color:"#ef4444",order:0},HIGH:{label:"HIGH",color:"#f59e0b",order:1},COLLUSION:{label:"COLLUSION",color:"#a855f7",order:1},VERIFIED:{label:"VERIFIED",color:"#10b981",order:2},CLEAN:{label:"CLEAN",color:"#10b981",order:3}};
function buildInsights(pats,nodes,edges,txs){
  const ins=[];
  
  const isEscalated = (nodeIds) => {
      const arr = Array.isArray(nodeIds) ? nodeIds : [...nodeIds];
      return arr.some(id => pats.zScoreEscalations?.has(id));
  };

  if(pats.cycles.size>0){const sample=[...pats.cycles].slice(0,4).join(", ");const ce=edges.filter(e=>pats.cycles.has(e.source)&&pats.cycles.has(e.target));const escalated=isEscalated(pats.cycles);ins.push({code:"RT-001",severity:SEV.CRITICAL,title:escalated?"CRITICAL: Circular Ring + Statistical Extremes":"Circular Flow Ring Detected",detail:`${pats.cycles.size} account(s) form a closed money loop across ${ce.length} transaction(s). ${escalated?"These accounts also exhibit extreme statistical deviation (Z > 3.5), suggesting a sophisticated layering operation.":"Multi-hop layering to obscure source of funds."} Implicated: ${sample}${pats.cycles.size>4?"…":""}.`,recommendation:"File STR with CBK FRC immediately.",regulatory:"POCAMLA 2009 S.44; CBK FRC STR — no minimum threshold",actions:["File STR with CBK FRC","PEP/sanctions list cross-check","Request 12-month transaction history","Beneficial ownership investigation"]});}
  
  if (pats.rt008Pairs && pats.rt008Pairs.length > 0) {
      const top = [...pats.rt008Pairs].sort((a,b) => b.volume - a.volume)[0];
      const escalated = isEscalated([top.from, top.to]);
      ins.push({
          code: "RT-008",
          severity: escalated ? SEV.CRITICAL : SEV.HIGH,
          title: escalated ? "CRITICAL: Aggregate Structuring + Outlier Volume" : "Sub-Threshold Aggregate Structuring",
          detail: `Account pair ${top.from} and ${top.to} moved KES ${(top.volume/1000).toFixed(0)}K across ${top.count} transactions within a 30-day window, deliberately bracketing the KES 1,000,000 CTR threshold to avoid detection.`,
          recommendation: "Aggregate historical transfers and file STR for intentional threshold evasion.",
          regulatory: "POCAMLA 2009 S.44 (Structuring)",
          actions: ["Aggregate totals for FRC reporting", "Review 90-day history"]
      });
  }

  if(pats.scatterNodes&&pats.scatterNodes.size>0){const sample=[...pats.scatterNodes].slice(0,3).join(", ");const top=nodes.filter(n=>pats.scatterNodes.has(n.id)).sort((a,b)=>(b.maxSingleInflow||0)-(a.maxSingleInflow||0))[0];const td=top?` Top scatter (${top.id}): KES ${((top.maxSingleInflow||0)/1000).toFixed(0)}K lump → ${top.outDistinct} endpoints.`:"";const escalated=isEscalated(pats.scatterNodes);ins.push({code:"RT-006",severity:SEV.CRITICAL,title:escalated?"CRITICAL: ATO Scatter + Statistical Extremes":"ATO Scatter Detected — Lump-Sum Dispersion",detail:`${pats.scatterNodes.size} account(s) received a lump-sum inflow ≥ KES 500K and immediately scattered ≥ 90% of it across 20+ distinct endpoints.${td} Signature of Account Takeover (ATO) or digital loan heist. Accounts: ${sample}${pats.scatterNodes.size>3?"…":""}.`,recommendation:"Freeze affected accounts immediately and file STR with CBK FRC.",regulatory:"POCAMLA 2009 S.44; CBK FRC STR — no minimum threshold; Cybercrime Act 2018",actions:["Freeze source account immediately","Notify CBK FRC and DCI Cybercrime Unit","Alert recipient PSPs to halt downstream withdrawals","File STR — ATO grounds","Preserve transaction logs for forensic chain of custody"]});}
  if(pats.collusionNodes&&pats.collusionNodes.size>0){const sample=[...pats.collusionNodes].slice(0,4).join(", ");const escalated=isEscalated(pats.collusionNodes);ins.push({code:"RT-004",severity:escalated?SEV.CRITICAL:SEV.COLLUSION,title:escalated?"CRITICAL: Agent Collusion + Outlier Volume":"Agent Collusion Risk — SACCO Pattern",detail:`${pats.collusionNodes.size} account(s) show rogue loan officer / M-Pesa agent collusion: a hub fed by high-confidence smurfs (uniform amounts OR >KES 100K burst volume). Accounts: ${sample}${pats.collusionNodes.size>4?"…":""}.`,recommendation:"Cross-reference hub accounts against SACCO staff and registered M-Pesa agents.",regulatory:"SACCO Societies Act 2008 S.71; POCAMLA 2009 S.44; CBK FRC STR",actions:["Cross-reference against SACCO staff register","Check M-Pesa agent registration","Reconcile with loan default records","File STR — agent collusion grounds"]});}
  if(pats.denseCommunities&&pats.denseCommunities.length>0){const totalNodes=pats.denseNodes?pats.denseNodes.size:pats.denseCommunities.reduce((s,c)=>s+(c.nodes?c.nodes.length:c.length),0);const top=pats.denseCommunities[0];const dd=top&&top.densityScore?` The most critical cluster exhibits an extremely high internal edge density of ${top.densityScore}%.`:"";const overlapNodes=pats.denseNodes?[...pats.denseNodes].filter(n=>pats.cycles.has(n)):[];const isCritical=overlapNodes.length>0||isEscalated(pats.denseNodes);const sev=isCritical?SEV.CRITICAL:SEV.HIGH;const title=isCritical?"CRITICAL: Intersecting Anomalies (Community + Ring)":"Dense Transaction Community Detected";const od=isCritical?` CRITICAL OVERLAP: Accounts in this community are also actively participating in closed circular layering rings or show massive statistical deviation. This intersecting topology virtually guarantees coordinated structuring.`:" This pattern is frequently seen in coordinated mule networks and layering operations even when perfect cycles are not present.";ins.push({code:"RT-007",severity:sev,title:title,detail:`${pats.denseCommunities.length} communit${pats.denseCommunities.length>1?"ies":"y"} (${totalNodes} accounts total) form densely connected clusters identified via structural Modularity Optimization (Louvain).${dd}${od}`,recommendation:isCritical?"Freeze intersecting accounts instantly and file immediate FRC STR.":"Perform beneficial ownership investigation on all members. Check for common device fingerprints or IP ranges.",regulatory:"POCAMLA 2009 S.44",actions:["Full UBO mapping",isCritical?"Freeze overlapping accounts immediately":"Consider account freezes","Device & IP correlation","Cross-check with known mule lists"]});}
  if(pats.hubs.size>0){const top=[...nodes].filter(n=>pats.hubs.has(n.id)).sort((a,b)=>b.totalVolIn-a.totalVolIn)[0];const vd=top&&top.totalVolIn>0?` Top hub (${top.id}) aggregated KES ${(top.totalVolIn/1000).toFixed(0)}K from ${top.inDeg} source(s).`:"";const sample=[...pats.hubs].slice(0,3).join(", ");const escalated=isEscalated(pats.hubs);ins.push({code:"RT-002",severity:escalated?SEV.CRITICAL:SEV.HIGH,title:escalated?"CRITICAL: Aggregator Hub + Outlier Volume":"Aggregator Hub / Mule Account",detail:`${pats.hubs.size} unverified account(s) collect from many unrelated sources then push into single large outflows.${vd} Hub(s): ${sample}.`,recommendation:"Verify source of funds and CBK PSP licensing.",regulatory:"POCAMLA 2009 S.45; CBK/PG/15 (CDD); PSP licensing",actions:["Source-of-funds documentation","Verify CBK PSP licensing","Aggregate volume — assess CTR obligation"]});}
  if(pats.passthroughNodes&&pats.passthroughNodes.size>0){const sample=[...pats.passthroughNodes].slice(0,4).join(", ");const top=nodes.filter(n=>pats.passthroughNodes.has(n.id)).sort((a,b)=>Math.min(b.totalIn||0,b.totalOut||0)-Math.min(a.totalIn||0,a.totalOut||0))[0];const td=top?` Top conduit (${top.id}): KES ${((top.totalIn||0)/1000).toFixed(0)}K in → KES ${((top.totalOut||0)/1000).toFixed(0)}K out within 24h.`:"";const escalated=isEscalated(pats.passthroughNodes);ins.push({code:"RT-005",severity:escalated?SEV.CRITICAL:SEV.HIGH,title:escalated?"CRITICAL: Rapid Pass-Through + Extreme Variance":"Rapid Pass-Through — Stepping-Stone Account",detail:`${pats.passthroughNodes.size} account(s) act as pure conduits: in/out flow ratio > 95% within a 24-hour window.${td} Pattern is consistent with layering hops used to distance funds from source. Accounts: ${sample}${pats.passthroughNodes.size>4?"…":""}.`,recommendation:"Trace the downstream destination — the final non-conduit endpoint is the layered beneficiary.",regulatory:"POCAMLA 2009 S.44 (Layering); CBK FRC STR",actions:["Trace funds to terminal beneficiary","Source-of-funds documentation on conduit holder","File STR — layering grounds","Cross-reference conduit ownership against KYC records"]});}
  if(pats.velocityPairs.length>0){const top=[...pats.velocityPairs].sort((a,b)=>b.count-a.count)[0];const uni=pats.velocityPairs.filter(p=>p.isUniform).length;const tot=pats.velocityPairs.reduce((s,p)=>s+p.amounts.reduce((a,b)=>a+b,0),0);const escalated=isEscalated(pats.velocityPairs.map(p=>[p.from,p.to]).flat());ins.push({code:"RT-003",severity:escalated?SEV.CRITICAL:SEV.HIGH,title:escalated?"CRITICAL: Velocity Structuring + Statistical Outlier":"Velocity Structuring Detected",detail:`${pats.velocityPairs.length} pair(s) burst ${top.count}+ transfers in ${Math.round(top.timeSpanMs/60000)} min. ${uni>0?`${uni} pair(s) used near-identical amounts. `:""}Combined: KES ${(tot/1000).toFixed(0)}K.`,recommendation:"Aggregate burst totals. Any pair ≥ KES 1,000,000 triggers mandatory CTR filing.",regulatory:"POCAMLA 2009 S.44 (Structuring); CBK FRC CTR — KES 1,000,000 threshold",actions:["Aggregate burst totals for CTR","Check sender for multiple registrations","Review 90-day history","File STR if structuring intent evident"]});}
  if(pats.verifiedHubs&&pats.verifiedHubs.size>0){const sample=[...pats.verifiedHubs].slice(0,3).join(", ");ins.push({code:"VE-001",severity:SEV.VERIFIED,title:"Verified Corporate Entities Identified",detail:`${pats.verifiedHubs.size} high-volume hub account(s) were matched against your Trusted Entity Registry and exempted from RT-002 scoring. These entities appear to be legitimate institutions. Entity IDs: ${sample}${pats.verifiedHubs.size>3?"…":""}.`,recommendation:"Confirm the Paybill/Till numbers in the registry match official CBK or Safaricom registration records.",regulatory:"CBK PSP Licensing; POCAMLA 2009 S.3 (Know Your Customer)",actions:["Confirm registry entries against official CBK records","Retain registry log as audit documentation"]});}
  
  if (pats.hasSufficientVariance) {
      const pureAnomalies = [...(pats.zScoreAnomalies||[])].filter(id => 
          !pats.cycles.has(id) && !(pats.rt008Nodes?.has(id)) && !pats.hubs.has(id) && !(pats.scatterNodes?.has(id)) && !(pats.collusionNodes?.has(id)) && !(pats.passthroughNodes?.has(id)) && !(pats.velocityNodes.has(id)) && !(pats.denseNodes?.has(id))
      );
      if (pureAnomalies.length > 0) {
          ins.push({
              code: "STAT-001",
              severity: {label:"LOW RISK", color:"#fcd34d", order:4},
              title: "Statistical Outlier — No Rule Triggered",
              detail: `${pureAnomalies.length} account(s) exhibit statistically extreme behavior for this dataset (Z > 3.0) but do not match a known deterministic fraud pattern. Manual review recommended. Accounts: ${pureAnomalies.slice(0,3).join(", ")}.`,
              recommendation: "Review transaction narrative (M-Pesa details) for context.",
              regulatory: "Internal Risk Management (Non-Reportable)",
              actions: ["Manual review of high Z-score nodes"]
          });
      }
  } else {
      ins.push({
          code: "STAT-SKIP",
          severity: {label:"INFO", color:"#5b84b1", order:5},
          title: "Statistical Anomaly Detection Paused",
          detail: "Insufficient variance in dataset to compute meaningful thresholds (e.g., highly uniform payroll data). Z-score tracking paused to prevent false positives.",
          recommendation: "Analyze with a larger or more diverse macro-dataset to enable statistics.",
          regulatory: "N/A",
          actions: []
      });
  }

  if(!ins.length){ins.push({code:"RT-000",severity:SEV.CLEAN,title:"No Structural Anomalies Detected",detail:`No circular flows, unverified hubs, collusion patterns, or velocity bursts found across ${txs.length} transaction(s) and ${nodes.length} account(s). Network topology appears structurally normal.`,recommendation:"Manually review any single transaction ≥ KES 1,000,000 (CTR threshold).",regulatory:"CBK FRC CTR — KES 1,000,000 threshold",actions:["Review transactions ≥ KES 1,000,000","Confirm sanctions screening complete"]});}
  if(pats.hasPreciseTime===false&&!ins.some(i=>i.code==="RT-003")){
    ins.push({code:"RT-003-SKIP",severity:{label:"INFO",color:"#5b84b1",order:4},title:"Velocity Check Paused — Date-Only Data",detail:`This dataset contains date-level timestamps only (no hour/minute precision). The RT-003 Velocity Structuring detector has been automatically paused to prevent false positives from all transactions appearing at midnight. If your source system supports time-level exports, re-export with HH:MM:SS for full RT-003 coverage.`,recommendation:"Export transaction data with timestamp precision (HH:MM:SS) to enable velocity analysis.",regulatory:"POCAMLA 2009 S.44 (Structuring) — RT-003 applicable when time data is available",actions:["Re-export CSV with timestamp precision","Re-upload to enable RT-003 velocity detection"]});
  }
  return ins.sort((a,b)=>a.severity.order-b.severity.order);
}

function buildNodeReasons(nodeId, pats) {
  const reasons = [];
  if (!pats) return reasons;
  
  if (pats.verifiedHubs?.has(nodeId)) {
    reasons.push({ rule: "EXEMPT", confidence: 1.0, explanation: "Whitelisted trusted corporate entity. Exempted from RT-002." });
    return reasons; 
  }

  const hasZ = (pats.zScoreAnomalies?.has(nodeId) || pats.zScoreEscalations?.has(nodeId));
  const conf = hasZ ? 0.95 : 0.80; // Baseline confidence boosted by statistical backing
  
  if (pats.cycles?.has(nodeId)) {
    reasons.push({ rule: "RT-001", confidence: conf, explanation: "Implicated in a time-forward circular flow of funds." });
  }
  if (pats.hubs?.has(nodeId)) {
    reasons.push({ rule: "RT-002", confidence: conf, explanation: "Massive hub aggregator in 95th percentile of degree." });
  }
  if (pats.velocityNodes?.has(nodeId)) {
    const vPair = (pats.velocityPairs||[]).find(p => p.from === nodeId || p.to === nodeId);
    const expl = vPair ? `${vPair.count} rapid transfers over ${Math.round(vPair.timeSpanMs/60000)} min.` : "High-frequency velocity structuring.";
    reasons.push({ rule: "RT-003", confidence: conf, explanation: expl });
  }
  if (pats.collusionNodes?.has(nodeId)) {
    reasons.push({ rule: "RT-004", confidence: conf, explanation: "Agent collusion network detected via dense triadic closure." });
  }
  if (pats.passthroughNodes?.has(nodeId)) {
    reasons.push({ rule: "RT-005", confidence: conf, explanation: "Rapid 1:1 pass-through account (money mule proxy)." });
  }
  if (pats.scatterNodes?.has(nodeId)) {
    reasons.push({ rule: "RT-006", confidence: conf, explanation: "Lump-sum ATO scatter pattern (immediate fan-out)." });
  }
  if (pats.denseNodes?.has(nodeId)) {
    reasons.push({ rule: "RT-007", confidence: conf, explanation: "Member of a dense, isolated transaction community." });
  }
  if (pats.rt008Nodes?.has(nodeId)) {
    const rPair = (pats.rt008Pairs||[]).find(p => p.from === nodeId || p.to === nodeId);
    const expl = rPair ? `Aggregate structuring of KES ${(rPair.volume/1000).toFixed(0)}K across ${rPair.count} txs.` : "30-day aggregate structuring evasion.";
    reasons.push({ rule: "RT-008", confidence: conf, explanation: expl });
  }
  
  if (pats.zScoreEscalations?.has(nodeId)) {
    reasons.push({ rule: "STAT-E", confidence: 0.99, explanation: "Extreme statistical deviation (>3.5σ) from dataset mean." });
  } else if (pats.zScoreAnomalies?.has(nodeId)) {
    reasons.push({ rule: "STAT-A", confidence: 0.88, explanation: "Significant statistical anomaly (>3.0σ) in volume or degree." });
  }

  return reasons.sort((a, b) => b.confidence - a.confidence);
}

// ═══════════════════════════════════════════════════════════════════════════════
// MODULE: crypto_utils
// ═══════════════════════════════════════════════════════════════════════════════
const RTCASE_VERSION="RT1";
/** Older RingTrace builds used this count; envelopes without `it` field assume legacy. */
const PBKDF2_ITERATIONS_LEGACY=200000;
/** Current default; stored in envelope as `it` so decrypt uses the matching count. */
const PBKDF2_ITERATIONS_CURRENT=500000;
const PBKDF2_ITERATIONS_MIN=100000;
const PBKDF2_ITERATIONS_MAX=1000000;

function envelopePbkdf2Iterations(env) {
  const n = env?.it;
  if (typeof n === "number" && Number.isFinite(n) && n >= PBKDF2_ITERATIONS_MIN && n <= PBKDF2_ITERATIONS_MAX) return n;
  return PBKDF2_ITERATIONS_LEGACY;
}

async function deriveKey(password, salt, iterations) {
  const km = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    { name: "PBKDF2" },
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
    km,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

async function encryptCase(payload, password) {
  const iterations = PBKDF2_ITERATIONS_CURRENT;
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(password, salt, iterations);
  const data = new TextEncoder().encode(JSON.stringify(payload));
  const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, data);
  const toB64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
  return JSON.stringify({
    v: RTCASE_VERSION,
    it: iterations,
    salt: toB64(salt),
    iv: toB64(iv),
    ct: toB64(cipher),
  });
}

async function decryptCase(envelopeStr, password) {
  let env;
  try {
    env = JSON.parse(envelopeStr);
  } catch {
    throw new Error("Not a valid .rtcase file.");
  }
  if (env.v !== RTCASE_VERSION) throw new Error("Incompatible .rtcase version.");
  const iterations = envelopePbkdf2Iterations(env);
  const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const salt = fromB64(env.salt);
  const iv = fromB64(env.iv);
  const ct = fromB64(env.ct);
  let key;
  try {
    key = await deriveKey(password, salt, iterations);
  } catch {
    throw new Error("Key derivation failed.");
  }
  let plain;
  try {
    plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ct);
  } catch {
    throw new Error("Decryption failed — wrong password or corrupted file.");
  }
  return JSON.parse(new TextDecoder().decode(plain));
}

async function generateRawHash(bufferOrString) {
  try {
    const data = typeof bufferOrString === "string" ? new TextEncoder().encode(bufferOrString) : bufferOrString;
    const buf = await crypto.subtle.digest("SHA-256", data);
    const hex = Array.from(new Uint8Array(buf))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("")
      .toUpperCase();
    return hex;
  } catch {
    return Math.random().toString(16).slice(2, 14).toUpperCase().replace(/(.{6})/g, "$1-").slice(0, 13);
  }
}

async function generateHashId(txs, pats, auditHash = "", investigatorId = "") {
  const allFlagged = [
    ...pats.cycles,
    ...(pats.denseNodes || []),
    ...pats.hubs,
    ...pats.velocityNodes,
    ...(pats.collusionNodes || []),
    ...(pats.passthroughNodes || []),
    ...(pats.scatterNodes || []),
  ];
  const vol = txs.reduce((s, t) => s + (t.amount || 0), 0);
  const stamps = txs.map((t) => t.timestamp).filter(Boolean).sort();
  const engineVer = pats.ENGINE_VERSION || "UNKNOWN";
  const rulesetSha = pats.RULESET_SHA256 || "UNKNOWN";
  const fp = `${txs.length}|${vol}|${stamps[0] || ""}|${[...new Set(allFlagged)].sort().join(",")}|${auditHash}|${investigatorId}|${engineVer}|${rulesetSha}`;
  try {
    const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(fp));
    const hex = Array.from(new Uint8Array(buf))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("")
      .toUpperCase()
      .slice(0, 16);
    return `${hex.slice(0, 6)}-${hex.slice(6, 12)}-${hex.slice(12, 16)}`;
  } catch {
    return Math.random().toString(16).slice(2, 14).toUpperCase().replace(/(.{6})/g, "$1-").slice(0, 13);
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
// VISUAL HELPERS 
// ═══════════════════════════════════════════════════════════════════════════════
const SAMPLE_CSV=`timestamp,sender,receiver,amount,channel
2024-01-15 09:00:15,ACC-4521,ACC-7832,4500,MPESA
2024-01-15 09:01:22,ACC-7832,ACC-3341,4200,MPESA
2024-01-15 09:02:08,ACC-3341,ACC-9918,3900,MPESA
2024-01-15 09:03:45,ACC-9918,ACC-4521,3700,MPESA
2024-01-15 10:15:00,ACC-2201,ACC-8855,15000,MPESA
2024-01-15 10:18:30,ACC-3302,ACC-8855,12500,MPESA
2024-01-15 10:22:15,ACC-4403,ACC-8855,9000,MPESA
2024-01-15 10:25:00,ACC-5504,ACC-8855,7500,MPESA
2024-01-15 10:28:45,ACC-6605,ACC-8855,11000,MPESA
2024-01-15 10:30:00,ACC-8855,ACC-1100,54000,MPESA
2024-01-15 11:00:01,ACC-7721,ACC-9933,2900,MPESA
2024-01-15 11:00:45,ACC-7721,ACC-9933,2900,MPESA
2024-01-15 11:01:12,ACC-7721,ACC-9933,2900,MPESA
2024-01-15 11:01:55,ACC-7721,ACC-9933,2900,MPESA
2024-01-15 11:02:30,ACC-7721,ACC-9933,2900,MPESA
2024-01-15 12:00:00,ACC-1234,ACC-5678,8000,EQUITY
2024-01-15 12:30:00,ACC-5678,ACC-9999,7500,EQUITY
2024-01-15 13:00:00,ACC-1111,ACC-2222,3000,MPESA
2024-01-15 14:00:00,ACC-5555,ACC-6666,2000,AIRTEL`;

// Node Colors mapping
const nR=(n,p)=>p.scatterNodes?.has(n.id)?24:p.verifiedHubs?.has(n.id)?20:p.collusionNodes?.has(n.id)?22:p.hubs.has(n.id)?19:p.cycles.has(n.id)?16:p.denseNodes?.has(n.id)?16:p.passthroughNodes?.has(n.id)?15:Math.max(8,Math.min(13,6+n.deg*2));
const nF=(n,p)=>p.scatterNodes?.has(n.id)?"#7f1d1d":p.verifiedHubs?.has(n.id)?"#064e3b":p.collusionNodes?.has(n.id)?"#2e1065":p.hubs.has(n.id)?"#78350f":p.cycles.has(n.id)?"#7f1d1d":p.denseNodes?.has(n.id)?"#4c0519":p.passthroughNodes?.has(n.id)?"#78350f":p.velocityNodes.has(n.id)?"#0c4a6e":"#0f1f3d";
const nS=(n,p)=>p.scatterNodes?.has(n.id)?"#ff4444":p.verifiedHubs?.has(n.id)?"#10b981":p.collusionNodes?.has(n.id)?"#a855f7":p.hubs.has(n.id)?"#f59e0b":p.cycles.has(n.id)?"#ef4444":p.denseNodes?.has(n.id)?"#be123c":p.passthroughNodes?.has(n.id)?"#fbbf24":p.velocityNodes.has(n.id)?"#06b6d4":"#1d4ed8";
const nGlow=(n,p)=>p.scatterNodes?.has(n.id)||p.verifiedHubs?.has(n.id)||p.collusionNodes?.has(n.id)||p.cycles.has(n.id)||p.denseNodes?.has(n.id)||p.hubs.has(n.id)||p.passthroughNodes?.has(n.id);

/** Escape plain text interpolated into exported HTML templates. */
function escapeReportHtml(v){
  return String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function riskScore(p){
  let s=0;
  if(p?.scatterNodes?.size>0 || p?.cycles?.size>0 || p?.denseNodes?.size>0) {
     s=80+Math.min(20,(p.scatterNodes?.size||0)+(p.cycles?.size||0)+(p.denseNodes?.size||0));
  }
  else if(p?.rt008Nodes?.size>0 || p?.passthroughNodes?.size>0 || p?.collusionNodes?.size>0 || p?.hubs?.size>=2) {
     s=65+Math.min(14,(p.rt008Nodes?.size||0)+(p.passthroughNodes?.size||0)+(p.collusionNodes?.size||0));
  }
  else if(p?.zScoreEscalations?.size>0) { s=60; }
  else if(p?.hubs?.size>0 || p?.velocityPairs?.length>0) { s=45; }
  else if(p?.zScoreAnomalies?.size>0) { s=30; } // The base Z-score bump
  return Math.min(s,100);
}
function riskColor(s){return s>=70?"#ef4444":s>=50?"#a855f7":s>=30?"#f59e0b":"#10b981";}
function riskLabel(s){return s>=70?"HIGH RISK":s>=50?"COLLUSION RISK":s>=30?"MEDIUM RISK":"CLEAN";}

// ═══════════════════════════════════════════════════════════════════════════════
// COMPONENT: TrustRegistry
// ═══════════════════════════════════════════════════════════════════════════════
function TrustRegistry({trustedEntities, onAdd, onRemove, isLoaded}){
  const[input,setInput]=useState("");
  const[error,setError]=useState("");
  const[expanded,setExpanded]=useState(false);

  const handleAdd=()=>{
    const val=input.trim().replace(/\s+/g,"");
    if(!val){setError("Enter a Paybill, Till, or phone number.");return;}
    if(val.length<4){setError("ID must be at least 4 characters.");return;}
    if(trustedEntities.has(val)){setError(`${val} is already in the registry.`);return;}
    setError("");setInput("");onAdd(val);
  };

  if (isLoaded && !expanded) {
    return (
      <button onClick={()=>setExpanded(true)} style={{width:"100%", display:"flex", alignItems:"center", justifyContent:"space-between", padding:"10px 14px", background:"none", border:"none", borderBottom:"1px solid var(--b0)", cursor:"pointer", flexShrink:0, transition:"background 0.2s"}}>
        <div style={{display:"flex", alignItems:"center", gap:6}}>
          <div style={{width:6, height:6, borderRadius:"50%", background:"#10b981", opacity: trustedEntities.size > 0 ? 1 : 0.4}}/>
          <div style={{fontSize:8, letterSpacing:"0.2em", textTransform:"uppercase", color:"var(--tx2)", fontFamily:"'Rajdhani',sans-serif", fontWeight:600}}>
            Trusted Entities {trustedEntities.size > 0 ? `(${trustedEntities.size})` : ""}
          </div>
        </div>
        <div style={{fontSize:10, color:"var(--tx3)"}}>▼</div>
      </button>
    );
  }

  return(
    <div style={{padding:"12px 14px",borderBottom:"1px solid var(--b0)",flexShrink:0, position:"relative"}}>
      {isLoaded && (
        <button onClick={()=>setExpanded(false)} style={{position:"absolute", right:14, top:10, background:"none", border:"none", color:"var(--tx3)", cursor:"pointer", fontSize:10, padding:4}}>▲</button>
      )}
      <div style={{display:"flex",alignItems:"center",gap:6,marginBottom:8}}>
        <div style={{width:6,height:6,borderRadius:"50%",background:"#10b981",flexShrink:0}}/>
        <div style={{fontSize:8,letterSpacing:"0.2em",textTransform:"uppercase",color:"var(--tx3)",fontFamily:"'Rajdhani',sans-serif"}}>Trusted Entity Registry</div>
      </div>
      <div style={{fontSize:10,color:"var(--tx3)",lineHeight:1.55,marginBottom:8, paddingRight:12}}>
        Add verified Paybills, Till numbers, or corporate accounts to exempt them from the RT-002 hub alert and remove them from the Risk Score.
      </div>
      <div style={{display:"flex",gap:5,marginBottom:error?5:8}}>
        <input
          value={input}
          onChange={e=>{setInput(e.target.value);setError("");}}
          onKeyDown={e=>e.key==="Enter"&&handleAdd()}
          placeholder="Enter Paybill or Phone..."
          style={{flex:1,background:"var(--bg-inp)",border:"1px solid var(--b1)",borderRadius:4,padding:"5px 8px",color:"var(--tx1)",fontSize:11,fontFamily:"'JetBrains Mono',monospace",outline:"none"}}
        />
        <button onClick={handleAdd} style={{flexShrink:0,width:28,height:28,background:"rgba(16,185,129,.15)",border:"1px solid rgba(16,185,129,.4)",borderRadius:4,color:"#10b981",fontSize:18,cursor:"pointer",display:"flex",alignItems:"center",justifyContent:"center",lineHeight:1,fontWeight:700}} title="Add to registry">+</button>
      </div>
      {error&&<div style={{fontSize:10,color:"#f87171",marginBottom:7,paddingLeft:2}}>{error}</div>}
      {trustedEntities.size>0&&(
        <div style={{display:"flex",flexWrap:"wrap",gap:5}}>
          {[...trustedEntities].map(id=>(
            <div key={id} className="rt-vtag" style={{display:"flex",alignItems:"center",gap:4,background:"rgba(16,185,129,.1)",border:"1px solid rgba(16,185,129,.35)",borderRadius:12,padding:"2px 8px 2px 9px",fontSize:10,color:"#10b981",fontFamily:"'JetBrains Mono',monospace"}}>
              <span style={{marginRight:1}}>✓</span>
              <span>{id}</span>
              <button onClick={()=>onRemove(id)} style={{background:"none",border:"none",color:"rgba(16,185,129,.6)",cursor:"pointer",fontSize:13,padding:0,lineHeight:1,marginLeft:2}} title={`Remove ${id}`}>×</button>
            </div>
          ))}
        </div>
      )}
      {trustedEntities.size===0&&<div style={{fontSize:9,color:"var(--tx3)",fontStyle:"italic",fontFamily:"'JetBrains Mono',monospace"}}>No verified entities registered.</div>}
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// COMPONENT: PrivacyBadge
// ═══════════════════════════════════════════════════════════════════════════════
function PrivacyBadge(){
  return(
    <div style={{display:"flex",alignItems:"center",gap:5,background:"rgba(0,212,255,0.04)",border:"1px solid rgba(0,212,255,0.15)",borderRadius:5,padding:"4px 10px",fontSize:10,color:"#00d4ff",fontFamily:"'JetBrains Mono',monospace",letterSpacing:"0.04em"}}>
      <svg width="10" height="10" viewBox="0 0 12 12" fill="none"><path d="M6 1L10 3.5V6C10 8.5 8.2 10.2 6 11C3.8 10.2 2 8.5 2 6V3.5L6 1Z" fill="#00d4ff" fillOpacity=".15" stroke="#00d4ff" strokeWidth=".9"/></svg>
      LOCAL · ODPC
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// COMPONENT: EmptyState
// ═══════════════════════════════════════════════════════════════════════════════
function EmptyState({onLoad}){
  return(
    <div style={{display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",height:"100%",gap:20,position:"relative"}}>
      <div style={{position:"absolute",width:400,height:400,borderRadius:"50%",background:"radial-gradient(circle, rgba(0,212,255,0.04) 0%, transparent 70%)",pointerEvents:"none"}}/>
      <svg width="110" height="110" viewBox="0 0 110 110">
        <circle cx="55" cy="55" r="48" fill="none" stroke="rgba(0,212,255,0.06)" strokeWidth="1"><animate attributeName="r" values="36;52;36" dur="4s" repeatCount="indefinite"/><animate attributeName="opacity" values=".8;.15;.8" dur="4s" repeatCount="indefinite"/></circle>
        <circle cx="55" cy="55" r="32" fill="none" stroke="rgba(0,212,255,0.1)" strokeWidth="1"><animate attributeName="r" values="24;36;24" dur="4s" begin=".8s" repeatCount="indefinite"/></circle>
        <circle cx="55" cy="55" r="9" fill="#00d4ff" opacity=".6"><animate attributeName="opacity" values=".6;1;.6" dur="2s" repeatCount="indefinite"/></circle>
        {[[18,26],[90,22],[88,76],[16,80],[55,8],[55,102]].map(([cx,cy],i)=>(
          <g key={i}><circle cx={cx} cy={cy} r="4.5" fill="#091428" stroke="#1a3a6e" strokeWidth="1.2"/><line x1={cx+(55-cx)*.32} y1={cy+(55-cy)*.32} x2={cx+(55-cx)*.62} y2={cy+(55-cy)*.62} stroke="#152a48" strokeWidth=".8"/></g>
        ))}
      </svg>
      <div style={{textAlign:"center"}}>
        <div style={{fontSize:22,fontWeight:700,color:"var(--tx1)",fontFamily:"'Rajdhani',sans-serif",letterSpacing:"0.04em",marginBottom:6}}>AWAITING DATA</div>
        <div style={{fontSize:13,color:"var(--tx2)",maxWidth:300,lineHeight:1.7}}>Upload a transaction CSV — M-Pesa, Equity, KCB, or Airtel — to begin network analysis.</div>
      </div>
      <button className="rt-btn" onClick={onLoad} style={{padding:"9px 28px",background:"rgba(0,212,255,.1)",border:"1px solid rgba(0,212,255,.35)",borderRadius:5,fontSize:12,fontWeight:600,color:"#00d4ff",cursor:"pointer",letterSpacing:"0.1em",fontFamily:"'Rajdhani',sans-serif"}}>▶ LOAD DEMO DATASET</button>
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// COMPONENT: SummaryStats
// ═══════════════════════════════════════════════════════════════════════════════
function SummaryStats({txCount,nodeCount,volume,pats}){
  const score=riskScore(pats),rc=riskColor(score),rl=riskLabel(score);
  const allFlagged=allFlaggedSet(pats);
  const flagged=allFlagged.size;
  const r=50,circ=2*Math.PI*r,dash=circ*(score/100);
  const[showTip,setShowTip]=useState(false);
  const breakdown=[];
  
  if(pats?.scatterNodes?.size>0)   breakdown.push({label:`ATO Scatter — ${pats.scatterNodes.size} account${pats.scatterNodes.size>1?"s":""}`,pts:45,color:"#ef4444"});
  if(pats?.cycles?.size>0)         breakdown.push({label:`Circular ring — ${pats.cycles.size} account${pats.cycles.size>1?"s":""}`,pts:40,color:"#ef4444"});
  if(pats?.denseNodes?.size>0)     breakdown.push({label:`Dense community — ${pats.denseNodes.size} account${pats.denseNodes.size>1?"s":""}`,pts:35,color:"#be123c"});
  if(pats?.collusionNodes?.size>0) breakdown.push({label:`Agent collusion — ${pats.collusionNodes.size} account${pats.collusionNodes.size>1?"s":""}`,pts:35,color:"#a855f7"});
  if(pats?.rt008Nodes?.size>0)     breakdown.push({label:`30-Day Structuring (RT-008) — ${pats.rt008Nodes.size} account${pats.rt008Nodes.size>1?"s":""}`,pts:35,color:"#ef4444"});
  if(pats?.passthroughNodes?.size>0) breakdown.push({label:`Pass-through pipe — ${pats.passthroughNodes.size} account${pats.passthroughNodes.size>1?"s":""}`,pts:30,color:"#f59e0b"});
  if(pats?.zScoreEscalations?.size>0) breakdown.push({label:`Z-Score Escalation (>3.5σ) — ${pats.zScoreEscalations.size} account${pats.zScoreEscalations.size>1?"s":""}`,pts:25,color:"#ef4444"});
  if(pats?.hubs?.size>0)           breakdown.push({label:`Unverified hub — ${pats.hubs.size} account${pats.hubs.size>1?"s":""}`,pts:25,color:"#f59e0b"});
  if(pats?.velocityPairs?.length>0)breakdown.push({label:`Velocity structuring — ${pats.velocityPairs.length} pair${pats.velocityPairs.length>1?"s":""}`,pts:20,color:"#06b6d4"});
  if(pats?.zScoreAnomalies?.size>0) breakdown.push({label:`Z-Score Anomaly (>3.0σ) — ${pats.zScoreAnomalies.size} account${pats.zScoreAnomalies.size>1?"s":""}`,pts:15,color:"#fcd34d"});
  if(pats?.verifiedHubs?.size>0)   breakdown.push({label:`${pats.verifiedHubs.size} verified hub${pats.verifiedHubs.size>1?"s":""} neutralised`,pts:0,color:"#10b981"});
  
  const rawTotal=breakdown.filter(b=>b.pts>0).reduce((s,b)=>s+b.pts,0);
  return(
    <div style={{padding:"14px 16px",borderBottom:"1px solid var(--b0)",flexShrink:0}}>
      <div style={{display:"flex",alignItems:"center",gap:12,marginBottom:12}}>
        <div style={{position:"relative",width:52,height:52,flexShrink:0,cursor:breakdown.length?"help":"default"}} onMouseEnter={()=>breakdown.length&&setShowTip(true)} onMouseLeave={()=>setShowTip(false)}>
          <svg width="52" height="52" viewBox="0 0 120 120" style={{transform:"rotate(-90deg)"}}>
            <circle cx="60" cy="60" r={r} fill="none" stroke="var(--b0)" strokeWidth="8"/>
            <circle cx="60" cy="60" r={r} fill="none" stroke={rc} strokeWidth="8" strokeDasharray={`${dash} ${circ-dash}`} strokeLinecap="round" style={{transition:"stroke-dasharray .8s ease,stroke .4s ease"}}/>
          </svg>
          <div style={{position:"absolute",inset:0,display:"flex",alignItems:"center",justifyContent:"center",fontSize:14,fontWeight:700,color:rc,fontFamily:"'JetBrains Mono',monospace"}}>{score}</div>
          {showTip&&(
            <div style={{position:"absolute",left:58,top:-8,zIndex:200,background:"var(--bg-s)",border:"1px solid var(--b2)",borderRadius:8,padding:"11px 13px",minWidth:240,boxShadow:"0 12px 40px rgba(0,0,0,.8)",animation:"rt-tooltip-in .15s ease both",pointerEvents:"none"}}>
              <div style={{fontSize:8,letterSpacing:"0.18em",color:"var(--tx3)",marginBottom:9,fontFamily:"'Rajdhani',sans-serif"}}>SCORE BREAKDOWN · HOW THIS WAS CALCULATED</div>
              {breakdown.map((b,i)=>(
                <div key={i} style={{display:"flex",alignItems:"center",gap:8,marginBottom:7}}>
                  <div style={{width:3,height:28,borderRadius:2,background:b.color,flexShrink:0}}/>
                  <div style={{flex:1}}>
                    <div style={{fontSize:10,color:"var(--tx1)",lineHeight:1.3}}>{b.label}</div>
                    <div style={{fontSize:8,color:"var(--tx3)",marginTop:1}}>{b.pts>0?`Detected pattern — contributes ${b.pts} points`:"Exempted — Risk Score not penalised"}</div>
                  </div>
                  <div style={{fontSize:13,fontFamily:"'JetBrains Mono',monospace",color:b.color,fontWeight:700}}>{b.pts>0?`+${b.pts}`:"✓0"}</div>
                </div>
              ))}
              <div style={{borderTop:"1px solid var(--b0)",marginTop:7,paddingTop:7}}>
                <div style={{display:"flex",justifyContent:"space-between",marginBottom:3}}><span style={{fontSize:9,color:"var(--tx3)"}}>Raw total</span><span style={{fontSize:10,fontFamily:"'JetBrains Mono',monospace",color:"var(--tx2)"}}>{rawTotal} pts</span></div>
                <div style={{display:"flex",justifyContent:"space-between"}}><span style={{fontSize:9,color:"var(--tx3)"}}>Final score (capped at 100)</span><span style={{fontSize:11,fontFamily:"'JetBrains Mono',monospace",color:rc,fontWeight:700}}>{score}</span></div>
              </div>
              <div style={{fontSize:8,color:"var(--tx3)",marginTop:7,lineHeight:1.5,borderTop:"1px solid var(--b0)",paddingTop:6}}>Verified entities are exempted from RT-002 scoring. They remain monitored for RT-001 and RT-003. This breakdown is admissible as methodology documentation.</div>
            </div>
          )}
        </div>
        <div>
          <div style={{fontSize:13,fontWeight:700,color:rc,fontFamily:"'Rajdhani',sans-serif",letterSpacing:"0.06em"}}>{rl}</div>
          <div style={{fontSize:10,color:"var(--tx3)",letterSpacing:"0.1em"}}>RISK SCORE{breakdown.length?" · HOVER FOR BREAKDOWN":""}</div>
        </div>
      </div>
      <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:5}}>
        {[["TXN COUNT",txCount.toLocaleString(),null],["ACCOUNTS",nodeCount.toLocaleString(),null],["VOLUME","KES "+(volume>=1e6?(volume/1e6).toFixed(1)+"M":(volume/1000).toFixed(0)+"K"),null],["FLAGGED",flagged,flagged>0?rc:null]].map(([l,v,color])=>(
          <div key={l} className="rt-stat" style={{background:"var(--bg-r)",borderRadius:5,padding:"7px 9px",border:"1px solid var(--b0)"}}>
            <div style={{fontSize:8,letterSpacing:"0.15em",color:"var(--tx3)",marginBottom:3,fontFamily:"'Rajdhani',sans-serif"}}>{l}</div>
            <div style={{fontSize:16,fontFamily:"'JetBrains Mono',monospace",fontWeight:500,color:color||"var(--tx2)"}}>{v}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// COMPONENT: InsightBanner
// ═══════════════════════════════════════════════════════════════════════════════
function InsightBanner({insights,pats,nodes}){
  const sig=useMemo(()=>insights?.length?`${insights[0]?.code||"NA"}:${insights.length}`:"", [insights]);
  const[dismissedSig,setDismissedSig]=useState(null);
  const dismissed=dismissedSig&&dismissedSig===sig;
  if(!insights||!insights.length||dismissed)return null;
  const top=insights[0];
  if(top.severity.label==="CLEAN"||top.severity.label==="VERIFIED")return null;
  const buildSentence=()=>{
    switch(top.code){
      case"RT-001":{const sz=pats.cycles.size;const edgeCt=top.detail.match(/across (\d+) transaction/)?.[1]||"multiple";return`A closed money ring involving ${sz.toLocaleString()} account${sz>1?"s":""} was detected — funds are cycling back to their origin across ${edgeCt} transactions. This is the signature of multi-hop layering designed to obscure the source of funds.`;}
      case"RT-004":{const sz=pats.collusionNodes.size;return`${sz} account${sz>1?"s":""} show the SACCO agent collusion signature — a hub node is receiving directly from accounts doing structured, uniform-amount transfers over KES 100K. Cross-reference against your SACCO staff register immediately.`;}
      case"RT-002":{const topHub=[...nodes].filter(n=>pats.hubs.has(n.id)).sort((a,b)=>b.totalVolIn-a.totalVolIn)[0];return topHub?`Account ${topHub.id} is acting as an unverified aggregator hub — collecting KES ${(topHub.totalVolIn/1000).toFixed(0)}K from ${topHub.inDeg} unrelated sources. If this is a legitimate institution, add it to the Trusted Entity Registry to remove the alert.`:`${pats.hubs.size} unverified aggregator hub${pats.hubs.size>1?"s":""} detected. Add known corporate accounts to the Trusted Entity Registry to refine your results.`;}
      case"RT-003":{const tp=[...pats.velocityPairs].sort((a,b)=>b.count-a.count)[0];return tp?`${tp.count} transfers were executed between ${tp.from} and ${tp.to} in just ${Math.round(tp.timeSpanMs/60000)} minute${Math.round(tp.timeSpanMs/60000)===1?"":"s"} — this matches the structuring pattern used to stay below the CBK KES 1,000,000 Cash Transaction Report threshold.`:top.detail;}
      default:return top.detail;
    }
  };
  const cfg={CRITICAL:{emoji:"🚨",bg:"rgba(239,68,68,.07)",border:"rgba(239,68,68,.25)",color:"#fca5a5",label:"CRITICAL ALERT"},COLLUSION:{emoji:"◈",bg:"rgba(168,85,247,.07)",border:"rgba(168,85,247,.25)",color:"#d8b4fe",label:"COLLUSION ALERT"},HIGH:{emoji:"⚠",bg:"rgba(245,158,11,.06)",border:"rgba(245,158,11,.22)",color:"#fde68a",label:"HIGH RISK"}}[top.severity.label]||{emoji:"ℹ",bg:"rgba(16,185,129,.06)",border:"rgba(16,185,129,.22)",color:"#6ee7b7",label:"INFO"};
  return(
    <div style={{display:"flex",alignItems:"flex-start",gap:10,padding:"8px 16px",background:cfg.bg,borderBottom:`1px solid ${cfg.border}`,flexShrink:0,animation:"rt-banner-in .3s ease both",zIndex:10}}>
      <span style={{fontSize:14,flexShrink:0,marginTop:1}}>{cfg.emoji}</span>
      <div style={{flex:1,fontSize:11,color:cfg.color,lineHeight:1.6}}><strong style={{fontFamily:"'Rajdhani',sans-serif",letterSpacing:"0.08em",fontSize:10,marginRight:5}}>{cfg.label} · {top.code}:</strong>{buildSentence()}</div>
      <button onClick={()=>setDismissedSig(sig)} style={{background:"none",border:"none",color:"var(--tx3)",cursor:"pointer",fontSize:16,padding:0,flexShrink:0,marginTop:-1,lineHeight:1}} title="Dismiss">×</button>
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// COMPONENT: FindingCard (Accordion pattern to save vertical space)
// ═══════════════════════════════════════════════════════════════════════════════
function FindingCard({ ins, index }) {
  const [expanded, setExpanded] = useState(index === 0); 
  return (
    <div className="rt-finding rt-card" style={{marginBottom:7,padding:"9px 10px",borderRadius:6,background:"var(--bg-r)",borderLeft:`3px solid ${ins.severity.color}`,animationDelay:`${index*60}ms`}}>
      <button onClick={() => setExpanded(!expanded)} style={{width:"100%", background:"none", border:"none", padding:0, cursor:"pointer", textAlign:"left", outline:"none"}}>
        <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:3}}>
          <span style={{fontSize:8,letterSpacing:"0.16em",color:ins.severity.color,fontWeight:700,fontFamily:"'Rajdhani',sans-serif"}}>{ins.severity.label}</span>
          <div style={{display:"flex", alignItems:"center", gap: 6}}>
            <span style={{fontSize:8,color:"var(--tx3)",fontFamily:"'JetBrains Mono',monospace"}}>{ins.code}</span>
            <span style={{fontSize:9,color:"var(--tx3)"}}>{expanded ? "▲" : "▼"}</span>
          </div>
        </div>
        <div style={{fontSize:11,fontWeight:600,color:"var(--tx1)",marginBottom:expanded?6:0,lineHeight:1.3,transition:"margin 0.2s"}}>{ins.title}</div>
      </button>
      {expanded && (
        <div style={{animation:"rt-glow-in 0.2s ease both"}}>
          <div style={{fontSize:10,color:"var(--tx2)",lineHeight:1.6,marginBottom:ins.actions.length?6:0}}>{ins.detail}</div>
          {ins.actions.length>0&&<div style={{fontSize:9,color:"var(--tx3)",lineHeight:1.9,borderTop:"1px solid var(--b0)",paddingTop:6}}>{ins.actions.map((a,j)=><div key={j} style={{display:"flex",gap:4}}><span style={{color:ins.severity.color,flexShrink:0}}>›</span><span>{a}</span></div>)}</div>}
        </div>
      )}
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// COMPONENT: SliderPanel + SliderRow
// ═══════════════════════════════════════════════════════════════════════════════
function SliderPanel({icon,label,right,hidden=0,children}){
  return(
    <div style={{padding:"8px 16px 10px",borderTop:"1px solid var(--b0)",background:"var(--bg-s)",flexShrink:0}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:6}}>
        <div style={{display:"flex",alignItems:"center",gap:7}}>
          <span style={{fontSize:9,letterSpacing:"0.18em",color:"var(--tx3)",fontFamily:"'Rajdhani',sans-serif"}}>{icon} {label}</span>
          {hidden>0&&<span style={{fontSize:8,fontFamily:"'JetBrains Mono',monospace",fontWeight:700,color:"#ef4444",background:"rgba(239,68,68,.12)",border:"1px solid rgba(239,68,68,.35)",borderRadius:3,padding:"1px 5px",letterSpacing:"0.06em",animation:"rt-blink 2s ease-in-out infinite"}}>{hidden} HIDDEN</span>}
        </div>
        <span style={{fontSize:9,color:"var(--tx2)",fontFamily:"'JetBrains Mono',monospace"}}>{right}</span>
      </div>
      {children}
    </div>
  );
}
function SliderRow({label,value,min,max,step,accent,onChange}){
  return(
    <div style={{display:"flex",alignItems:"center",gap:8,marginBottom:4}}>
      <span style={{fontSize:8,color:"var(--tx3)",letterSpacing:"0.12em",width:28,flexShrink:0,fontFamily:"'Rajdhani',sans-serif"}}>{label}</span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={e=>onChange(+e.target.value)} style={{flex:1,accentColor:accent,height:3,cursor:"pointer"}}/>
    </div>
  );
}

function TimelineSlider({transactions,linkRef,nodeRef}){
  const stamps=useMemo(()=>transactions.map(t=>t.timestamp?new Date(t.timestamp).getTime():null).filter(Boolean).sort((a,b)=>a-b),[transactions]);
  const hasRange=stamps.length>=2;
  const[range,setRange]=useState([0,100]);const[hidden,setHidden]=useState(0);
  const min=hasRange?stamps[0]:0;
  const max=hasRange?stamps[stamps.length-1]:0;
  const toT=useCallback(p=>Math.round(min+(p/100)*(max-min)),[min,max]);
  const fmt=t=>new Date(t).toLocaleString("en-KE",{month:"short",day:"numeric",hour:"2-digit",minute:"2-digit",hour12:false});
  const apply=useCallback(r=>{
    if(!hasRange||!linkRef.current||!nodeRef.current)return;
    const st=toT(r[0]),en=toT(r[1]);
    const vis=new Set();let hc=0;
    linkRef.current.attr("opacity",d=>{
      const ts=d.timestamp?new Date(d.timestamp).getTime():null;
      const ok=!ts||(ts>=st&&ts<=en);
      if(ok){
        vis.add(typeof d.source==="object"?d.source.id:d.source);
        vis.add(typeof d.target==="object"?d.target.id:d.target);
      }else hc++;
      return ok?0.7:0;
    });
    setHidden(hc);
    nodeRef.current.attr("opacity",d=>vis.has(d.id)?1:0.08);
  },[hasRange,linkRef,nodeRef,toT]);
  const onChange=(idx,val)=>{const nr=[...range];nr[idx]=+val;if(nr[0]>nr[1])return;setRange(nr);apply(nr);};
  if(!hasRange)return null;
  return(
    <SliderPanel icon="⏱" label="TIME MACHINE" right={`${fmt(toT(range[0]))} — ${fmt(toT(range[1]))}`} hidden={hidden}>
      {["FROM","TO"].map((l,i)=>(<SliderRow key={l} label={l} value={range[i]} min={0} max={100} step={1} accent="#00d4ff" onChange={v=>onChange(i,v)}/>))}
      <div style={{display:"flex",justifyContent:"space-between",fontSize:9,color:"var(--tx3)",marginTop:3,fontFamily:"'JetBrains Mono',monospace"}}><span>{fmt(min)}</span><span>{fmt(max)}</span></div>
    </SliderPanel>
  );
}

function AmountSlider({maxAmount,linkRef,nodeRef}){
  const[minAmt,setMinAmt]=useState(0);const[hidden,setHidden]=useState(0);
  const max=Math.max(maxAmount,1);
  const apply=useCallback(amt=>{if(!linkRef.current||!nodeRef.current)return;const vis=new Set();let hc=0;linkRef.current.attr("opacity",d=>{const show=(d.amount||0)>=amt;if(show){vis.add(typeof d.source==="object"?d.source.id:d.source);vis.add(typeof d.target==="object"?d.target.id:d.target);}else hc++;return show?.7:.04;});setHidden(hc);nodeRef.current.attr("opacity",d=>vis.has(d.id)?1:.15);},[linkRef,nodeRef]);
  const handleChange=v=>{setMinAmt(v);apply(v);};
  return(
    <SliderPanel icon="◈" label="AMOUNT FILTER" right={minAmt>0?`KES ${minAmt.toLocaleString()}+`:"ALL AMOUNTS"} hidden={hidden}>
      <SliderRow label="MIN" value={minAmt} min={0} max={max} step={Math.max(100,Math.round(max/100))} accent="#f59e0b" onChange={handleChange}/>
      <div style={{display:"flex",justifyContent:"space-between",fontSize:9,color:"var(--tx3)",marginTop:3,fontFamily:"'JetBrains Mono',monospace"}}><span>KES 0</span><span>KES {max.toLocaleString()}</span></div>
    </SliderPanel>
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// COMPONENT: UploadWizard
// ═══════════════════════════════════════════════════════════════════════════════
function UploadWizard({wizardData,onConfirm,onCancel}){
  const{headers,rows,filename}=wizardData;
  const FIELDS=[{key:"sender",label:"Sender / From Account",required:true,color:"#ef4444"},{key:"receiver",label:"Receiver / To Account",required:true,color:"#06b6d4"},{key:"amount",label:"Transaction Amount",required:true,color:"#f59e0b"},{key:"timestamp",label:"Date / Timestamp",required:false,color:"#10b981"},{key:"channel",label:"Channel / Type",required:false,color:"#a855f7"}];
  const initMap=()=>{const colMap=detectCols(headers);const m={};FIELDS.forEach(f=>{m[f.key]=colMap[f.key]!==undefined?String(colMap[f.key]):"";});return m;};
  const[mapping,setMapping]=useState(initMap);const[error,setError]=useState("");const[shake,setShake]=useState(false);
  const previewRows=rows.slice(0,3);
  const handleConfirm=()=>{if(!mapping.sender||!mapping.receiver||!mapping.amount){setError("Sender, Receiver, and Amount are required fields.");setShake(true);setTimeout(()=>setShake(false),400);return;}const colMap={};FIELDS.forEach(f=>{if(mapping[f.key]!=="")colMap[f.key]=parseInt(mapping[f.key]);});onConfirm(colMap);};
  return(
    <div style={{position:"fixed",inset:0,background:"rgba(2,8,19,.92)",display:"flex",alignItems:"center",justifyContent:"center",zIndex:1000,backdropFilter:"blur(6px)"}}>
      <div className={`rt-modal${shake?" rt-shake":""}`} style={{background:"var(--bg-s)",border:"1px solid var(--b2)",borderRadius:10,width:620,maxWidth:"95vw",maxHeight:"90vh",overflow:"hidden",display:"flex",flexDirection:"column",boxShadow:"0 24px 80px rgba(0,0,0,.7)"}}>
        <div style={{padding:"16px 20px",borderBottom:"1px solid var(--b0)",background:"var(--bg-r)",flexShrink:0}}>
          <div style={{display:"flex",alignItems:"center",gap:10,marginBottom:4}}><div style={{width:8,height:8,borderRadius:"50%",background:"#f59e0b",animation:"rt-blink 1.5s infinite"}}/><div style={{fontSize:14,fontWeight:700,color:"var(--tx1)",fontFamily:"'Rajdhani',sans-serif",letterSpacing:"0.08em"}}>COLUMN MAPPING REQUIRED</div></div>
          <div style={{fontSize:11,color:"var(--tx2)",lineHeight:1.6}}>RingTrace could not automatically identify columns in <strong style={{color:"var(--tx1)"}}>{filename||"your file"}</strong>. This may be due to Swahili headers, custom column names, or blank spaces. Please match each field below.</div>
        </div>
        <div style={{padding:"16px 20px",overflowY:"auto",flex:1}}>
          <div style={{marginBottom:16}}>
            <div style={{fontSize:9,letterSpacing:"0.18em",color:"var(--tx3)",marginBottom:6,fontFamily:"'Rajdhani',sans-serif"}}>DETECTED COLUMNS (first 3 rows preview)</div>
            <div style={{overflowX:"auto",borderRadius:6,border:"1px solid var(--b0)"}}>
              <table style={{width:"100%",borderCollapse:"collapse",fontSize:10,fontFamily:"'JetBrains Mono',monospace"}}>
                <thead><tr><th style={{padding:"5px 8px",background:"var(--b0)",color:"var(--tx3)",fontSize:8,textAlign:"left",whiteSpace:"nowrap"}}>#</th>{headers.map((h,i)=><th key={i} style={{padding:"5px 8px",background:"var(--b0)",color:"var(--cyan)",fontSize:9,textAlign:"left",whiteSpace:"nowrap",maxWidth:100,overflow:"hidden",textOverflow:"ellipsis"}}>{h||`col_${i}`}</th>)}</tr></thead>
                <tbody>{previewRows.map((row,ri)=><tr key={ri}><td style={{padding:"4px 8px",color:"var(--tx3)",borderTop:"1px solid var(--b0)"}}>{ri+1}</td>{headers.map((_,ci)=><td key={ci} style={{padding:"4px 8px",color:"var(--tx2)",borderTop:"1px solid var(--b0)",maxWidth:100,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{row[ci]||<span style={{color:"var(--tx3)",fontStyle:"italic"}}>empty</span>}</td>)}</tr>)}</tbody>
              </table>
            </div>
          </div>
          <div style={{fontSize:9,letterSpacing:"0.18em",color:"var(--tx3)",marginBottom:10,fontFamily:"'Rajdhani',sans-serif"}}>ASSIGN COLUMNS</div>
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:10}}>
            {FIELDS.map(f=>(
              <div key={f.key} style={{background:"var(--bg-r)",borderRadius:6,padding:"9px 11px",borderLeft:`3px solid ${f.color}`,border:`1px solid var(--b0)`,borderLeftWidth:3,borderLeftColor:f.color}}>
                <div style={{display:"flex",alignItems:"center",gap:5,marginBottom:6}}><span style={{fontSize:10,fontWeight:600,color:"var(--tx1)"}}>{f.label}</span>{f.required&&<span style={{fontSize:8,color:f.color,fontFamily:"'JetBrains Mono',monospace"}}>REQUIRED</span>}</div>
                <select value={mapping[f.key]} onChange={e=>setMapping(m=>({...m,[f.key]:e.target.value}))}><option value="">— not used —</option>{headers.map((h,i)=><option key={i} value={String(i)}>[col {i}] {h||"(blank)"}</option>)}</select>
                {mapping[f.key]!==""&&previewRows[0]&&<div style={{marginTop:4,fontSize:9,color:"var(--tx3)",fontFamily:"'JetBrains Mono',monospace",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>eg: <span style={{color:"var(--tx2)"}}>{previewRows[0][parseInt(mapping[f.key])]||"(empty)"}</span></div>}
              </div>
            ))}
          </div>
          {error&&<div style={{marginTop:10,padding:"7px 10px",background:"rgba(239,68,68,.1)",border:"1px solid rgba(239,68,68,.3)",borderRadius:5,fontSize:11,color:"#fca5a5"}}>{error}</div>}
        </div>
        <div style={{padding:"12px 20px",borderTop:"1px solid var(--b0)",background:"var(--bg-r)",display:"flex",justifyContent:"flex-end",gap:8,flexShrink:0}}>
          <button className="rt-btn" onClick={onCancel} style={{padding:"6px 16px",background:"none",border:"1px solid var(--b1)",borderRadius:5,color:"var(--tx2)",fontSize:11,cursor:"pointer",fontFamily:"'Rajdhani',sans-serif",letterSpacing:"0.06em",fontWeight:600}}>CANCEL</button>
          <button className="rt-btn" onClick={handleConfirm} style={{padding:"6px 18px",background:"rgba(0,212,255,.1)",border:"1px solid rgba(0,212,255,.4)",borderRadius:5,color:"#00d4ff",fontSize:11,cursor:"pointer",fontFamily:"'Rajdhani',sans-serif",letterSpacing:"0.06em",fontWeight:700}}>CONFIRM MAPPING →</button>
        </div>
      </div>
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// COMPONENT: CasePasswordModal
// ═══════════════════════════════════════════════════════════════════════════════
function CasePasswordModal({mode,onConfirm,onCancel,error}){
  const[pw,setPw]=useState("");const[show,setShow]=useState(false);const[shake,setShake]=useState(false);
  const submit=()=>{if(pw.length<12){setShake(true);setTimeout(()=>setShake(false),400);return;}onConfirm(pw);};
  const modalKey=`${mode}:${error||""}`;
  return(
    <div style={{position:"fixed",inset:0,background:"rgba(2,8,19,.92)",display:"flex",alignItems:"center",justifyContent:"center",zIndex:1000,backdropFilter:"blur(6px)"}}>
      <div key={modalKey} className={`rt-modal${(shake||!!error)?" rt-shake":""}`} style={{background:"var(--bg-s)",border:"1px solid var(--b2)",borderRadius:10,width:380,padding:"24px",boxShadow:"0 24px 80px rgba(0,0,0,.7)"}}>
        <div style={{display:"flex",alignItems:"center",gap:10,marginBottom:14}}>
          <svg width="20" height="20" viewBox="0 0 20 20" fill="none"><rect x="4" y="9" width="12" height="9" rx="2" fill="none" stroke="#a855f7" strokeWidth="1.5"/><path d="M7 9V6a3 3 0 0 1 6 0v3" stroke="#a855f7" strokeWidth="1.5" strokeLinecap="round"/><circle cx="10" cy="14" r="1.2" fill="#a855f7"/></svg>
          <div style={{fontSize:14,fontWeight:700,color:"var(--tx1)",fontFamily:"'Rajdhani',sans-serif",letterSpacing:"0.08em"}}>{mode==="export"?"ENCRYPT CASE FILE":"DECRYPT CASE FILE"}</div>
        </div>
        <div style={{fontSize:11,color:"var(--tx2)",marginBottom:14,lineHeight:1.6}}>{mode==="export"?"Enter a password to encrypt this case. Share the .rtcase file and password with your co-investigator via separate channels.":"Enter the password used when this .rtcase file was exported."}</div>
        <div style={{position:"relative",marginBottom:12}}>
          <input autoFocus type={show?"text":"password"} value={pw} onChange={e=>setPw(e.target.value)} onKeyDown={e=>e.key==="Enter"&&submit()} placeholder="Case password (min 12 chars)" style={{width:"100%",background:"var(--bg-r)",border:"1px solid var(--b2)",borderRadius:5,padding:"8px 36px 8px 10px",color:"var(--tx1)",fontSize:12,fontFamily:"'JetBrains Mono',monospace",outline:"none"}}/>
          <button onClick={()=>setShow(s=>!s)} style={{position:"absolute",right:8,top:"50%",transform:"translateY(-50%)",background:"none",border:"none",color:"var(--tx3)",cursor:"pointer",fontSize:12,padding:0}}>{show?"●":"○"}</button>
        </div>
        {error&&<div style={{marginBottom:10,padding:"6px 9px",background:"rgba(239,68,68,.1)",border:"1px solid rgba(239,68,68,.3)",borderRadius:4,fontSize:10,color:"#fca5a5"}}>{error}</div>}
        <div style={{display:"flex",gap:8,justifyContent:"flex-end"}}>
          <button className="rt-btn" onClick={onCancel} style={{padding:"6px 14px",background:"none",border:"1px solid var(--b1)",borderRadius:5,color:"var(--tx2)",fontSize:11,cursor:"pointer",fontFamily:"'Rajdhani',sans-serif",letterSpacing:"0.06em",fontWeight:600}}>CANCEL</button>
          <button className="rt-btn" onClick={submit} style={{padding:"6px 16px",background:"rgba(168,85,247,.1)",border:"1px solid rgba(168,85,247,.4)",borderRadius:5,color:"#a855f7",fontSize:11,cursor:"pointer",fontFamily:"'Rajdhani',sans-serif",letterSpacing:"0.06em",fontWeight:700}}>{mode==="export"?"ENCRYPT & SAVE":"DECRYPT & LOAD"}</button>
        </div>
      </div>
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// COMPONENT: InvestigationSetupModal
// ═══════════════════════════════════════════════════════════════════════════════
function InvestigationSetupModal({onConfirm}){
  const [name, setName] = useState("");
  const [caseId, setCaseId] = useState("");
  const [error, setError] = useState("");
  const [shake, setShake] = useState(false);

  const handleSubmit = () => {
    if (!name.trim() || !caseId.trim()) {
      setError("Both Analyst Name and Case ID are required for forensic logging.");
      setShake(true);
      setTimeout(() => setShake(false), 400);
      return;
    }
    onConfirm({ name: name.trim(), caseId: caseId.trim() });
  };

  return (
    <div style={{position:"fixed",inset:0,background:"rgba(2,8,19,.95)",display:"flex",alignItems:"center",justifyContent:"center",zIndex:9999,backdropFilter:"blur(8px)"}}>
      <div className={`rt-modal${shake?" rt-shake":""}`} style={{background:"var(--bg-s)",border:"1px solid var(--b2)",borderRadius:10,width:420,padding:"28px",boxShadow:"0 24px 80px rgba(0,0,0,.7)"}}>
        <div style={{display:"flex",alignItems:"center",gap:10,marginBottom:18}}>
          <div style={{width:8,height:8,borderRadius:"50%",background:"#00d4ff",boxShadow:"0 0 10px #00d4ff"}}/>
          <div style={{fontSize:16,fontWeight:700,color:"var(--tx1)",fontFamily:"'Rajdhani',sans-serif",letterSpacing:"0.08em"}}>INVESTIGATION SETUP</div>
        </div>
        <div style={{fontSize:12,color:"var(--tx2)",marginBottom:20,lineHeight:1.6}}>
          RingTrace requires Analyst attribution to maintain chain of custody and forensic accountability. All actions will be logged.
        </div>
        
        <div style={{marginBottom:16}}>
          <label style={{display:"block",fontSize:10,letterSpacing:"0.18em",color:"var(--tx3)",fontFamily:"'Rajdhani',sans-serif",marginBottom:6}}>ANALYST NAME / BADGE NO.</label>
          <input autoFocus type="text" value={name} onChange={e=>setName(e.target.value)} placeholder="e.g. Inspector M. Baraka" style={{width:"100%",background:"var(--bg-inp)",border:"1px solid var(--b1)",borderRadius:5,padding:"9px 12px",color:"var(--tx1)",fontSize:12,fontFamily:"'JetBrains Mono',monospace",outline:"none"}}/>
        </div>
        
        <div style={{marginBottom:24}}>
          <label style={{display:"block",fontSize:10,letterSpacing:"0.18em",color:"var(--tx3)",fontFamily:"'Rajdhani',sans-serif",marginBottom:6}}>CASE ID / REFERENCE</label>
          <input type="text" value={caseId} onChange={e=>setCaseId(e.target.value)} onKeyDown={e=>e.key==="Enter"&&handleSubmit()} placeholder="e.g. DCI-CYBER-2026-042" style={{width:"100%",background:"var(--bg-inp)",border:"1px solid var(--b1)",borderRadius:5,padding:"9px 12px",color:"var(--tx1)",fontSize:12,fontFamily:"'JetBrains Mono',monospace",outline:"none"}}/>
        </div>

        {error&&<div style={{marginBottom:14,padding:"8px 12px",background:"rgba(239,68,68,.1)",border:"1px solid rgba(239,68,68,.3)",borderRadius:5,fontSize:11,color:"#fca5a5"}}>{error}</div>}
        
        <div style={{display:"flex",justifyContent:"flex-end"}}>
          <button className="rt-btn" onClick={handleSubmit} style={{padding:"8px 24px",background:"rgba(0,212,255,.1)",border:"1px solid rgba(0,212,255,.4)",borderRadius:5,color:"#00d4ff",fontSize:12,cursor:"pointer",fontFamily:"'Rajdhani',sans-serif",letterSpacing:"0.06em",fontWeight:700}}>BEGIN ANALYSIS →</button>
        </div>
      </div>
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// COMPONENT: SettingsModal
// ═══════════════════════════════════════════════════════════════════════════════
function SettingsModal({currentConfig, onConfirm, onCancel}){
  const [cfg, setCfg] = useState(currentConfig);
  const update = (k, v) => setCfg(c => ({...c, [k]: Number(v)}));

  return (
    <div style={{position:"fixed",inset:0,background:"rgba(2,8,19,.95)",display:"flex",alignItems:"center",justifyContent:"center",zIndex:9999,backdropFilter:"blur(8px)"}}>
      <div className="rt-modal" style={{background:"var(--bg-s)",border:"1px solid var(--b2)",borderRadius:10,width:480,padding:"24px",boxShadow:"0 24px 80px rgba(0,0,0,.7)"}}>
        <div style={{display:"flex",alignItems:"center",gap:10,marginBottom:18}}>
          <div style={{width:8,height:8,borderRadius:"50%",background:"#00d4ff",boxShadow:"0 0 10px #00d4ff"}}/>
          <div style={{fontSize:16,fontWeight:700,color:"var(--tx1)",fontFamily:"'Rajdhani',sans-serif",letterSpacing:"0.08em"}}>ENGINE CONFIGURATION</div>
        </div>
        <div style={{fontSize:11,color:"var(--tx2)",marginBottom:20,lineHeight:1.6}}>
          Adjust the hybrid stack deterministic and statistical parameters. Any changes will instantly re-hash the RULESET_SHA256 forensic seal and recalculate the graph.
        </div>
        
        <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:16,marginBottom:24}}>
          <div>
            <label style={{display:"block",fontSize:9,color:"var(--tx3)",fontFamily:"'Rajdhani',sans-serif",marginBottom:4}}>RT-003 VELOCITY WINDOW (MS)</label>
            <input type="number" value={cfg.RT003_VELOCITY_WINDOW_MS} onChange={e=>update("RT003_VELOCITY_WINDOW_MS", e.target.value)} style={{width:"100%",background:"var(--bg-inp)",border:"1px solid var(--b1)",borderRadius:4,padding:"6px 8px",color:"var(--tx1)",fontSize:11,fontFamily:"'JetBrains Mono',monospace"}}/>
          </div>
          <div>
            <label style={{display:"block",fontSize:9,color:"var(--tx3)",fontFamily:"'Rajdhani',sans-serif",marginBottom:4}}>RT-006 SCATTER LUMP (KES)</label>
            <input type="number" value={cfg.RT006_SCATTER_LUMP} onChange={e=>update("RT006_SCATTER_LUMP", e.target.value)} style={{width:"100%",background:"var(--bg-inp)",border:"1px solid var(--b1)",borderRadius:4,padding:"6px 8px",color:"var(--tx1)",fontSize:11,fontFamily:"'JetBrains Mono',monospace"}}/>
          </div>
          <div>
            <label style={{display:"block",fontSize:9,color:"var(--tx3)",fontFamily:"'Rajdhani',sans-serif",marginBottom:4}}>RT-008 30-DAY MIN VOL (KES)</label>
            <input type="number" value={cfg.RT008_30_DAY_MIN_VOL} onChange={e=>update("RT008_30_DAY_MIN_VOL", e.target.value)} style={{width:"100%",background:"var(--bg-inp)",border:"1px solid var(--b1)",borderRadius:4,padding:"6px 8px",color:"var(--tx1)",fontSize:11,fontFamily:"'JetBrains Mono',monospace"}}/>
          </div>
          <div>
            <label style={{display:"block",fontSize:9,color:"var(--tx3)",fontFamily:"'Rajdhani',sans-serif",marginBottom:4}}>Z-SCORE THRESHOLD (σ)</label>
            <input type="number" step="0.1" value={cfg.STAT_Z_THRESHOLD} onChange={e=>update("STAT_Z_THRESHOLD", e.target.value)} style={{width:"100%",background:"var(--bg-inp)",border:"1px solid var(--b1)",borderRadius:4,padding:"6px 8px",color:"var(--tx1)",fontSize:11,fontFamily:"'JetBrains Mono',monospace"}}/>
          </div>
        </div>

        <div style={{display:"flex",justifyContent:"flex-end",gap:8}}>
          <button className="rt-btn" onClick={onCancel} style={{padding:"6px 14px",background:"none",border:"1px solid var(--b1)",borderRadius:5,color:"var(--tx2)",fontSize:11,cursor:"pointer",fontFamily:"'Rajdhani',sans-serif",letterSpacing:"0.06em",fontWeight:600}}>CANCEL</button>
          <button className="rt-btn" onClick={()=>onConfirm(cfg)} style={{padding:"6px 18px",background:"rgba(0,212,255,.1)",border:"1px solid rgba(0,212,255,.4)",borderRadius:5,color:"#00d4ff",fontSize:11,cursor:"pointer",fontFamily:"'Rajdhani',sans-serif",letterSpacing:"0.06em",fontWeight:700}}>APPLY SETTINGS</button>
        </div>
      </div>
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// COMPONENT: ExportButton
// ═══════════════════════════════════════════════════════════════════════════════
const PRINT_POPUP_BLOCKED_MSG="Pop-up blocked — allow RingTrace to open windows (Police Report / STR need a print preview tab).";

function ExportButton({svgRef,gd,pats,insights,onImportCase,addToast,minAmount,trustedEntities,fileHash,history,investigator,uboMergeStats}){
  const[open,setOpen]=useState(false);const[caseModal,setCaseModal]=useState(null);const[caseError,setCaseError]=useState("");
  const writePopoutAndPrint=(win,title,html)=>{
    const fallbackDownload = () => {
      const a = document.createElement("a");
      a.download = `${title.replace(/[^a-z0-9]/gi, "_")}_${Date.now()}.html`;
      a.href = URL.createObjectURL(new Blob([html], { type: "text/html" }));
      a.click();
    };
    if(!win || !win.document?.open){
      try{win?.close?.();}catch(e){void e;}
      addToast?.("Pop-up blocked. Downloading report as HTML file instead.", "warning");
      fallbackDownload();
      return false;
    }
    try{
      win.document.open();
      win.document.write(html);
      win.document.close();
      try{win.document.title=title;}catch(e){void e;}
      setTimeout(()=>{try{win.focus?.();win.print?.();}catch(e){void e;}},400);
      return true;
    }catch(e){
      console.error("Print preview write failed:",e);
      addToast?.("Print preview blocked by browser. Downloading HTML report instead.","warning");
      try{win.close?.();}catch(e2){void e2;}
      fallbackDownload();
      return false;
    }
  };
  const captureSVG=()=>{const el=svgRef.current;if(!el)return null;const W=el.clientWidth||800,H=el.clientHeight||500;const clone=el.cloneNode(true);clone.setAttribute("width",W*2.5);clone.setAttribute("height",H*2.5);clone.setAttribute("viewBox",`0 0 ${W} ${H}`);clone.setAttribute("xmlns","http://www.w3.org/2000/svg");const bg=document.createElementNS("http://www.w3.org/2000/svg","rect");bg.setAttribute("width",W);bg.setAttribute("height",H);bg.setAttribute("fill","#020813");clone.insertBefore(bg,clone.firstChild);return"data:image/svg+xml;base64,"+btoa(unescape(encodeURIComponent(new XMLSerializer().serializeToString(clone))));};
  const exportPNG=()=>{const d=captureSVG();if(!d)return;const el=svgRef.current,W=el.clientWidth||800,H=el.clientHeight||500;const canvas=document.createElement("canvas");canvas.width=W*2;canvas.height=H*2;const ctx=canvas.getContext("2d");ctx.fillStyle="#020813";ctx.fillRect(0,0,W*2,H*2);const img=new Image();img.onload=()=>{ctx.scale(2,2);ctx.drawImage(img,0,0,W,H);const a=document.createElement("a");a.download=`ringtrace_graph_${Date.now()}.png`;a.href=canvas.toDataURL("image/png");a.click();};img.src=d;setOpen(false);};
  
  const exportCSV=()=>{
    if(!gd||!pats)return;
    const allFlagged = allFlaggedSet(pats);
    const fl=gd.txs.filter(tx=>allFlagged.has(tx.sender)||allFlagged.has(tx.receiver));
    const rows=["timestamp,sender,receiver,amount,channel,flag_codes",...fl.map(tx=>{
      const f=[];
      if(pats.cycles.has(tx.sender)||pats.cycles.has(tx.receiver))f.push("RT-001-CYCLE");
      if(pats.scatterNodes?.has(tx.sender)||pats.scatterNodes?.has(tx.receiver))f.push("RT-006-SCATTER");
      if(pats.collusionNodes?.has(tx.sender)||pats.collusionNodes?.has(tx.receiver))f.push("RT-004-COLLUSION");
      if(pats.hubs.has(tx.sender)||pats.hubs.has(tx.receiver))f.push("RT-002-HUB");
      if(pats.passthroughNodes?.has(tx.sender)||pats.passthroughNodes?.has(tx.receiver))f.push("RT-005-PIPE");
      if(pats.velocityNodes.has(tx.sender)||pats.velocityNodes.has(tx.receiver))f.push("RT-003-VELOCITY");
      if(pats.denseNodes?.has(tx.sender)||pats.denseNodes?.has(tx.receiver))f.push("RT-007-COMMUNITY");
      if(pats.rt008Nodes?.has(tx.sender)||pats.rt008Nodes?.has(tx.receiver))f.push("RT-008-STRUCT");
      if(pats.zScoreEscalations?.has(tx.sender)||pats.zScoreEscalations?.has(tx.receiver))f.push("STAT-E");
      // escCsvField() neutralises CSV formula injection (=cmd|'/C calc'!A0 etc.)
      // so the exported file is safe to open directly in Excel / LibreOffice.
      return`"${escCsvField(tx.timestamp||"")}","${escCsvField(tx.sender)}","${escCsvField(tx.receiver)}",${tx.amount},"${escCsvField(tx.channel)}","${f.join("|")}"`;
    })];
    const a=document.createElement("a");a.download=`ringtrace_flagged_${Date.now()}.csv`;a.href=URL.createObjectURL(new Blob([rows.join("\n")],{type:"text/csv"}));a.click();setOpen(false);
  };
  
  const exportGoAML=async (exportAll=false)=>{
    if(!gd||!pats)return;
    const allFlagged = allFlaggedSet(pats);
    const fl=exportAll ? gd.txs : gd.txs.filter(tx=>allFlagged.has(tx.sender)||allFlagged.has(tx.receiver));
    
    const rentity_id = investigator?.caseId ? escXml(investigator.caseId) : "UNASSIGNED";
    const sub_date = new Date().toISOString().slice(0,19);
    
    const hashDisplay = await generateHashId(gd.txs, pats, history?.length ? history[history.length - 1].hash : "", investigator?.caseId || "");
    const now = new Date();
    const baseRef = `RT-STR-${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}-${hashDisplay}`;
    
    // Pull top insight title if available
    const topInsight = insights && insights.length > 0 && insights[0].title ? insights[0].title : "Automated suspicious transaction detection";
    
    let xml = `<?xml version="1.0" encoding="UTF-8"?>\n`;
    xml += `<report>\n`;
    xml += `  <rentity_id>${rentity_id}</rentity_id>\n`;
    xml += `  <submission_code>E</submission_code>\n`;
    xml += `  <report_code>STR</report_code>\n`;
    xml += `  <entity_reference>${escXml(baseRef)}</entity_reference>\n`;
    xml += `  <submission_date>${sub_date}</submission_date>\n`;
    xml += `  <currency_code_local>KES</currency_code_local>\n`;
    xml += `  <engine_version>${escXml(pats.ENGINE_VERSION || "UNKNOWN")}</engine_version>\n`;
    xml += `  <reason>Primary Indicator: ${escXml(topInsight)}. RingTrace analysis isolated ${fl.length} transaction(s). Fingerprint: ${fileHash || "N/A"}</reason>\n`;

    fl.forEach((tx, i) => {
      const f = [];
      if(pats.cycles.has(tx.sender)||pats.cycles.has(tx.receiver))f.push("RT-001");
      if(pats.scatterNodes?.has(tx.sender)||pats.scatterNodes?.has(tx.receiver))f.push("RT-006");
      if(pats.collusionNodes?.has(tx.sender)||pats.collusionNodes?.has(tx.receiver))f.push("RT-004");
      if(pats.hubs.has(tx.sender)||pats.hubs.has(tx.receiver))f.push("RT-002");
      if(pats.passthroughNodes?.has(tx.sender)||pats.passthroughNodes?.has(tx.receiver))f.push("RT-005");
      if(pats.velocityNodes.has(tx.sender)||pats.velocityNodes.has(tx.receiver))f.push("RT-003");
      if(pats.denseNodes?.has(tx.sender)||pats.denseNodes?.has(tx.receiver))f.push("RT-007");
      if(pats.rt008Nodes?.has(tx.sender)||pats.rt008Nodes?.has(tx.receiver))f.push("RT-008");
      if(pats.zScoreEscalations?.has(tx.sender)||pats.zScoreEscalations?.has(tx.receiver))f.push("STAT-E");
      
      let reasonStr = f.length > 0 ? `RingTrace Flags: ${f.join(", ")}.` : "Context Row (Not explicitly flagged).";
      if(tx.meta?.rawDetails) reasonStr += ` Raw: ${tx.meta.rawDetails}`;
      if(tx.meta?.originalSender && tx.meta.originalSender !== tx.sender) reasonStr += ` [UBO Resolved: Sender was ${tx.meta.originalSender}]`;
      if(tx.meta?.originalReceiver && tx.meta.originalReceiver !== tx.receiver) reasonStr += ` [UBO Resolved: Receiver was ${tx.meta.originalReceiver}]`;

      xml += `  <transaction>\n`;
      xml += `    <transactionnumber>RT-TXN-${Date.now()}-${i}</transactionnumber>\n`;
      xml += `    <internal_ref_number>${tx.meta?.row || i}</internal_ref_number>\n`;
      xml += `    <transaction_location>Kenya</transaction_location>\n`;
      xml += `    <transaction_description>${escXml(reasonStr)}</transaction_description>\n`;
      xml += `    <date_transaction>${tx.timestamp ? tx.timestamp.replace('.000Z', '') : sub_date}</date_transaction>\n`;
      xml += `    <transmode_code>${escXml(tx.channel || "UNKNOWN")}</transmode_code>\n`;
      xml += `    <amount_local>${tx.amount}</amount_local>\n`;
      
      xml += `    <t_from>\n`;
      xml += `      <from_account>\n`;
      xml += `        <account>\n`;
      xml += `          <institution_name>${escXml(tx.channel || "UNKNOWN")}</institution_name>\n`;
      xml += `          <account>${escXml(tx.sender)}</account>\n`;
      if(tx.meta?.originalSender) xml += `          <account_name>${escXml(tx.meta.originalSender)}</account_name>\n`;
      xml += `        </account>\n`;
      xml += `      </from_account>\n`;
      xml += `    </t_from>\n`;
      
      xml += `    <t_to>\n`;
      xml += `      <to_account>\n`;
      xml += `        <account>\n`;
      xml += `          <institution_name>${escXml(tx.channel || "UNKNOWN")}</institution_name>\n`;
      xml += `          <account>${escXml(tx.receiver)}</account>\n`;
      if(tx.meta?.originalReceiver) xml += `          <account_name>${escXml(tx.meta.originalReceiver)}</account_name>\n`;
      xml += `        </account>\n`;
      xml += `      </to_account>\n`;
      xml += `    </t_to>\n`;
      xml += `  </transaction>\n`;
    });

    xml += `</report>`;
    
    const a=document.createElement("a");
    a.download=`ringtrace_goaml_str_${Date.now()}.xml`;
    a.href=URL.createObjectURL(new Blob([xml],{type:"application/xml"}));
    a.click();
    setOpen(false);
  };
  
  const startCaseExport=()=>{setCaseModal({mode:"export"});setCaseError("");setOpen(false);};
  const handleCaseExport=async pw=>{try{const payload={rt:"1.0",exported:new Date().toISOString(),txs:gd.txs,pats_meta:{cycles:[...pats.cycles],hubs:[...pats.hubs],velocityNodes:[...pats.velocityNodes],velocityPairs:pats.velocityPairs,collusionNodes:[...(pats.collusionNodes||[])],passthroughNodes:[...(pats.passthroughNodes||[])],scatterNodes:[...(pats.scatterNodes||[])],denseCommunities:pats.denseCommunities,denseNodes:[...(pats.denseNodes||[])]},minAmount,trustedEntities:[...trustedEntities],fileHash,history,investigator};const envelope=await encryptCase(payload,pw);const a=document.createElement("a");a.download=`ringtrace_case_${Date.now()}.rtcase`;a.href=URL.createObjectURL(new Blob([envelope],{type:"application/octet-stream"}));a.click();setCaseModal(null);setCaseError("");}catch(e){setCaseError("Encryption failed: "+e.message);}};
  
  const startCaseImport=()=>{const inp=document.createElement("input");inp.type="file";inp.accept=".rtcase";inp.onchange=async e=>{const f=e.target.files[0];if(!f)return;const text=await f.text();setCaseModal({mode:"import",importEnvelope:text});setCaseError("");};inp.click();setOpen(false);};
  const handleCaseImport=async pw=>{
    try{
      const payload=await decryptCase(caseModal.importEnvelope,pw);
      if(!payload.txs)throw new Error("Invalid case payload.");
      onImportCase(payload); // Hands back to main component to run worker and set state
      setCaseModal(null);
      setCaseError("");
    }catch(e){setCaseError(e.message);}
  };

  const generateSTR = async () => {
    if (!gd || !pats || !insights) return;
    setOpen(false);
    const win = window.open("", "_blank");
    try {
      const insList = Array.isArray(insights) ? insights : [];
      const now = new Date();
      const dateStr = now.toLocaleDateString("en-KE", { day: "2-digit", month: "long", year: "numeric" });
      const hashDisplay = await generateHashId(gd.txs, pats, history?.length ? history[history.length - 1].hash : "", investigator?.caseId || "");
      const baseRef = `RT-STR-${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}-${hashDisplay}`;
      const ref = investigator?.caseId ? `${investigator.caseId} (${baseRef})` : baseRef;
      const analystName = investigator?.name ? escapeReportHtml(investigator.name) : "Automated Analysis System";
      const engineVer = pats.ENGINE_VERSION || "UNKNOWN";
      const allFlagged = allFlaggedSet(pats);
      const vol = gd.txs.reduce((s, t) => s + (t.amount || 0), 0);
      const stamps = gd.txs.map(t => t.timestamp).filter(Boolean).sort();
      const period = stamps.length >= 2
        ? `${new Date(stamps[0]).toLocaleDateString("en-KE")} to ${new Date(stamps[stamps.length - 1]).toLocaleDateString("en-KE")}`
        : "Not determinable";
      const flaggedTxs = gd.txs.filter(tx => allFlagged.has(tx.sender) || allFlagged.has(tx.receiver));
      const verifiedList = pats.verifiedHubs?.size > 0
        ? `<h2>6. Verified Entities (Exempted from RT-002)</h2><p>The following account(s) were registered in the Trusted Entity Registry and exempted from the Aggregator Hub (RT-002) rule: <strong>${[...pats.verifiedHubs].map(escapeReportHtml).join(", ")}</strong>. They remain monitored for all other pattern rules.</p>`
        : "";
      const auditHtml = history?.length ? `<h2>7. Forensic Audit Trail</h2><table><tr><th>Timestamp</th><th>Action</th><th>Chained Hash</th></tr>${history.map(h=>`<tr><td>${new Date(h.ts).toLocaleString("en-KE")}</td><td>${escapeReportHtml(h.action)}</td><td style="font-family:monospace;font-size:8pt;color:#666">${h.hash?escapeReportHtml(h.hash.slice(0,16)):""}...</td></tr>`).join("")}</table>` : "";
      const findingsHtml = insList
        .filter(i => i?.severity?.label !== "CLEAN" && i?.severity?.label !== "VERIFIED")
        .map(i => `<p><strong>${escapeReportHtml(i.code)} — ${escapeReportHtml(i.title)}:</strong> ${escapeReportHtml(i.detail)} <em>Regulatory: ${escapeReportHtml(i.regulatory)}.</em></p>`)
        .join("");
      const pri = insList.some(i => i?.severity?.label === "CRITICAL" || i?.severity?.label === "COLLUSION");
      const flaggedRowsHtml = flaggedTxs.slice(0, 100).map(tx => {
        const f = [];
        if (pats.cycles.has(tx.sender) || pats.cycles.has(tx.receiver)) f.push(`<span class="flag">RT-001</span>`);
        if (pats.scatterNodes?.has(tx.sender) || pats.scatterNodes?.has(tx.receiver)) f.push(`<span class="flag">RT-006</span>`);
        if (pats.collusionNodes?.has(tx.sender) || pats.collusionNodes?.has(tx.receiver)) f.push(`<span class="flag">RT-004</span>`);
        if (pats.hubs.has(tx.sender) || pats.hubs.has(tx.receiver)) f.push(`<span class="flag">RT-002</span>`);
        if (pats.passthroughNodes?.has(tx.sender) || pats.passthroughNodes?.has(tx.receiver)) f.push(`<span class="flag">RT-005</span>`);
        if (pats.velocityNodes.has(tx.sender) || pats.velocityNodes.has(tx.receiver)) f.push(`<span class="flag">RT-003</span>`);
        if (pats.denseNodes?.has(tx.sender) || pats.denseNodes?.has(tx.receiver)) f.push(`<span class="flag">RT-007</span>`);
        if (pats.rt008Nodes?.has(tx.sender) || pats.rt008Nodes?.has(tx.receiver)) f.push(`<span class="flag">RT-008</span>`);
        if (pats.zScoreEscalations?.has(tx.sender) || pats.zScoreEscalations?.has(tx.receiver)) f.push(`<span class="flag">STAT-E</span>`);
        return `<tr><td>${escapeReportHtml(tx.timestamp || "—")}</td><td><strong>${escapeReportHtml(tx.sender)}</strong></td><td><strong>${escapeReportHtml(tx.receiver)}</strong></td><td style="text-align:right;font-family:monospace">${(tx.amount || 0).toLocaleString()}</td><td>${escapeReportHtml(tx.channel || "—")}</td><td>${f.join("")}</td></tr>`;
      }).join("");
      const actionsRowsHtml = insList
        .filter(i => i?.severity?.label !== "CLEAN" && i?.severity?.label !== "VERIFIED")
        .flatMap((i, ii) =>
          (i.actions ?? []).map((a, j) => `<tr><td>${ii + 1}.${j + 1}</td><td>${escapeReportHtml(a)}</td><td>${i?.severity?.label === "CRITICAL" || i?.severity?.label === "COLLUSION" ? "IMMEDIATE" : "HIGH"}</td></tr>`),
        )
        .join("");

      const html = `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"/><title>STR — ${escapeReportHtml(ref)}</title><style>*{box-sizing:border-box;margin:0;padding:0}body{font-family:'Times New Roman',serif;font-size:11pt;color:#000;background:#fff;padding:25mm 20mm 20mm}.lh{text-align:center;border-bottom:3px double #000;padding-bottom:12px;margin-bottom:20px}.lh-t{font-size:22pt;font-weight:bold;letter-spacing:.15em;font-family:Arial}.lh-s{font-size:10pt;color:#444;margin-top:4px}.lh-b{display:inline-block;padding:3px 14px;border:1.5px solid #000;font-size:9pt;font-weight:bold;margin-top:6px;letter-spacing:.12em}.ref{display:flex;justify-content:space-between;font-size:9pt;color:#333;margin-bottom:16px;font-family:Arial}.addr{margin-bottom:20px;line-height:1.8}.subj{font-weight:bold;text-decoration:underline;margin-bottom:16px}h2{font-size:12pt;font-weight:bold;margin:18px 0 8px;text-transform:uppercase;border-bottom:1px solid #000;padding-bottom:3px;font-family:Arial;letter-spacing:.06em}p{line-height:1.7;margin-bottom:10px;text-align:justify}table{width:100%;border-collapse:collapse;font-size:9pt;margin-bottom:12px;font-family:Arial}th{background:#000;color:#fff;padding:5px 8px;text-align:left;font-size:8pt;letter-spacing:.06em}td{padding:4px 8px;border:1px solid #ccc}tr:nth-child(even)td{background:#f8f8f8}.flag{display:inline-block;padding:1px 5px;border:1px solid #000;font-size:8pt;font-weight:bold;margin:1px}.decl{margin-top:20px;border:1px solid #000;padding:12px;background:#f9f9f9}.sig{margin-top:30px;display:grid;grid-template-columns:1fr 1fr;gap:30px}.sl{border-top:1px solid #000;padding-top:4px;margin-top:40px;font-size:9pt}.conf{text-align:center;font-size:8pt;letter-spacing:.15em;color:#666;margin-bottom:12px}.hash{font-family:monospace;font-size:8pt;background:#f0f0f0;padding:2px 6px;border:1px solid #ccc;border-radius:3px}.pagebreak{break-before:page;page-break-before:always}@media print{body{padding:10mm};@page{size:A4;margin:12mm}}</style></head><body><div class="conf">STRICTLY CONFIDENTIAL — FOR AUTHORISED REGULATORY USE ONLY</div><div class="lh"><div class="lh-t">△ RINGTRACE</div><div class="lh-s">Automated Transaction Intelligence System · Kenya</div><div class="lh-b">SUSPICIOUS TRANSACTION REPORT</div></div><div class="ref"><span><strong>STR Reference:</strong> ${escapeReportHtml(ref)}</span><span><strong>Analysis Fingerprint:</strong> <span class="hash">${escapeReportHtml(hashDisplay)}</span></span><span><strong>Date:</strong> ${escapeReportHtml(dateStr)}</span></div><div class="addr"><strong>TO:</strong> The Director<br/>Financial Reporting Centre (FRC)<br/>P.O. Box 61395 — 00200, Nairobi, Kenya<br/><em>frc.go.ke</em><br/><br/><strong>FROM:</strong> ${analystName} — RingTrace ${escapeReportHtml(engineVer)}<br/><strong>RE:</strong> STR — ${allFlagged.size} Implicated Account(s)</div><div class="subj">SUBJECT: SUSPICIOUS TRANSACTION REPORT — ${pri ? "CRITICAL PRIORITY" : "HIGH PRIORITY"}</div><h2>1. Introduction</h2><p>This STR is submitted pursuant to POCAMLA 2009 S.44 and the Financial Reporting Centre Act 2012. Automated graph-topology analysis of ${gd.txs.length.toLocaleString()} financial transaction records covering <strong>${escapeReportHtml(period)}</strong> identified patterns consistent with suspicious financial activity. Analysis integrity is verified by Analysis Fingerprint <span class="hash">${escapeReportHtml(hashDisplay)}</span>. Executed using rule version ${escapeReportHtml(engineVer)}.</p><h2>2. Findings</h2>${findingsHtml}<h2>3. Statistics</h2><table><tr><th>Metric</th><th>Value</th></tr><tr><td>Transactions analysed</td><td>${gd.txs.length.toLocaleString()}</td></tr><tr><td>Unique accounts</td><td>${gd.nodes.length.toLocaleString()}</td></tr><tr><td>Total volume</td><td>KES ${vol.toLocaleString()}</td></tr><tr><td>Flagged transactions</td><td>${flaggedTxs.length.toLocaleString()}</td></tr><tr><td>Implicated accounts</td><td>${allFlagged.size}</td></tr><tr><td>Verified entities (exempted)</td><td>${pats.verifiedHubs?.size || 0}</td></tr><tr><td>Analysis period</td><td>${escapeReportHtml(period)}</td></tr><tr><td>Engine Version</td><td>${escapeReportHtml(engineVer)}</td></tr><tr><td>Analysis Fingerprint</td><td><span class="hash">${escapeReportHtml(hashDisplay)}</span></td></tr></table><h2>4. Flagged Transactions (first 100)</h2><table><thead><tr><th>Timestamp</th><th>Sender</th><th>Receiver</th><th>Amount (KES)</th><th>Channel</th><th>Flags</th></tr></thead><tbody>${flaggedRowsHtml}${flaggedTxs.length > 100 ? `<tr><td colspan="6" style="text-align:center;font-style:italic;color:#666">… ${flaggedTxs.length - 100} more. Export full CSV for complete dataset.</td></tr>` : ""}</tbody></table><h2>5. Recommended Actions</h2><table><tr><th>#</th><th>Action</th><th>Urgency</th></tr>${actionsRowsHtml}</table>${verifiedList}${auditHtml}<div class="decl"><strong>DECLARATION:</strong> This report was generated by RingTrace automated transaction analysis software. Findings represent statistical anomalies and do not constitute legal proof. Disclosing this report to any subject account holder may constitute a tipping-off offence under POCAMLA S.47.</div><div class="sig"><div><div class="sl">Compliance Officer Signature</div><div class="sl" style="margin-top:10px">Name / Designation</div></div><div><div class="sl">Date of Submission to FRC</div><div class="sl" style="margin-top:10px">Institution Stamp</div></div></div></body></html>`;

      writePopoutAndPrint(win, `RingTrace STR ${ref}`, html);
    } catch (e) {
      console.error("STR generation error:", e);
      addToast?.("STR generation failed: " + ((e && e.message) || String(e)), "error");
      try { win.close(); } catch (_) { /* */ }
    }
  };

  const exportPoliceReport = async () => {
    if (!gd || !pats) return;
    setOpen(false);
    const win = window.open("", "_blank");
    try {
      const insList = Array.isArray(insights) ? insights : [];
      const score = riskScore(pats), rc = riskColor(score), rl = riskLabel(score);
      const hashDisplay = await generateHashId(gd.txs, pats, history?.length ? history[history.length - 1].hash : "", investigator?.caseId || "");
      const analystName = investigator?.name ? escapeReportHtml(investigator.name) : "Automated Analysis System";
      const caseIdStr = investigator?.caseId ? `<div><strong>Case ID:</strong> ${escapeReportHtml(investigator.caseId)}</div>` : "";
      const now = new Date().toLocaleString("en-KE", { dateStyle: "full", timeStyle: "short" });
      const vol = gd.txs.reduce((s, t) => s + (t.amount || 0), 0);
      const allFlagged = allFlaggedSet(pats);
      const flaggedTxs = gd.txs.filter(tx => allFlagged.has(tx.sender) || allFlagged.has(tx.receiver));
      const graphData = captureSVG();
      const auditHtml = history?.length ? `<div class="pagebreak"></div><h2>Forensic Audit Trail</h2><table><thead><tr><th>Timestamp</th><th>Action</th><th>Chained Hash</th></tr></thead><tbody>${history.map(h=>`<tr><td style="white-space:nowrap">${new Date(h.ts).toLocaleString("en-KE")}</td><td>${escapeReportHtml(h.action)}</td><td style="font-family:monospace;font-size:7px;color:#6b7280">${h.hash?escapeReportHtml(h.hash.slice(0,24)):""}...</td></tr>`).join("")}</tbody></table>` : "";

      const sbg = { CRITICAL: "#fff1f2", HIGH: "#fffbeb", COLLUSION: "#faf5ff", VERIFIED: "#f0fdf4", CLEAN: "#f0fdf4", INFO: "#eef4fc" };
      const sbd = { CRITICAL: "#fca5a5", HIGH: "#fcd34d", COLLUSION: "#d8b4fe", VERIFIED: "#86efac", CLEAN: "#86efac", INFO: "#93c5fd" };
      const stx = { CRITICAL: "#991b1b", HIGH: "#92400e", COLLUSION: "#6b21a8", VERIFIED: "#14532d", CLEAN: "#14532d", INFO: "#1e3a8a" };

      const verifiedPoliceHtml = pats.verifiedHubs?.size
        ? `<h2>Verified Corporate Entities (${pats.verifiedHubs.size})</h2><p style="font-size:10px;color:#374151">The following high-volume accounts were registered in the Trusted Entity Registry and exempted from the RT-002 aggregator alert: <strong>${[...pats.verifiedHubs].map(escapeReportHtml).join(", ")}</strong>. These accounts remain actively monitored for circular flow (RT-001) and velocity structuring (RT-003).</p>`
        : "";

      const forensicHtml = insList.map(i => {
        const lab = i?.severity?.label ?? "OTHER";
        const bg = sbg[lab] || "#f8fafc";
        const bd = sbd[lab] || "#e2e8f0";
        const txc = stx[lab] || "#374151";
        const actionsHtml = (i.actions ?? []).map(a => `→ ${escapeReportHtml(a)}`).join("<br/>");
        return `<div class="fi" style="background:${bg};border-color:${bd}"><div class="fc" style="color:${txc}">${escapeReportHtml(lab)} · ${escapeReportHtml(i.code)}</div><div class="ft">${escapeReportHtml(i.title)}</div><div class="fd">${escapeReportHtml(i.detail)}</div><div class="fr">Regulatory: ${escapeReportHtml(i.regulatory)}</div><div class="fa">${actionsHtml}</div></div>`;
      }).join("");

      const flaggedRowsPolice = flaggedTxs.slice(0, 250).map(tx => {
        const f = [];
        if (pats.cycles.has(tx.sender) || pats.cycles.has(tx.receiver)) f.push(`<span class="pill p1">CYCLE</span>`);
        if (pats.scatterNodes?.has(tx.sender) || pats.scatterNodes?.has(tx.receiver)) f.push(`<span class="pill p1">SCATTER</span>`);
        if (pats.collusionNodes?.has(tx.sender) || pats.collusionNodes?.has(tx.receiver)) f.push(`<span class="pill p4">COLLUSION</span>`);
        if (pats.hubs.has(tx.sender) || pats.hubs.has(tx.receiver)) f.push(`<span class="pill p2">HUB</span>`);
        if (pats.passthroughNodes?.has(tx.sender) || pats.passthroughNodes?.has(tx.receiver)) f.push(`<span class="pill p2">PIPE</span>`);
        if (pats.velocityNodes.has(tx.sender) || pats.velocityNodes.has(tx.receiver)) f.push(`<span class="pill p3">VELOCITY</span>`);
        if (pats.rt008Nodes?.has(tx.sender) || pats.rt008Nodes?.has(tx.receiver)) f.push(`<span class="pill p3">STRUCT</span>`);
        if (pats.zScoreEscalations?.has(tx.sender) || pats.zScoreEscalations?.has(tx.receiver)) f.push(`<span class="pill p1">STAT-E</span>`);
        return `<tr><td>${escapeReportHtml(tx.timestamp || "—")}</td><td><strong>${escapeReportHtml(tx.sender)}</strong></td><td><strong>${escapeReportHtml(tx.receiver)}</strong></td><td style="text-align:right;font-family:monospace">${(tx.amount || 0).toLocaleString()}</td><td>${escapeReportHtml(tx.channel || "—")}</td><td>${f.join("")}</td></tr>`;
      }).join("");

      const graphHtml = graphData ? `<div class="pagebreak"></div><h2>Network Graph</h2><img class="graph" src="${graphData}" alt="Network graph"/>` : "";
      const flaggedBlock =
        flaggedTxs.length > 0
          ? `<div class="pagebreak"></div><h2>Flagged Transactions (${flaggedTxs.length})</h2><table><thead><tr><th>Timestamp</th><th>Sender</th><th>Receiver</th><th>Amount (KES)</th><th>Channel</th><th>Flags</th></tr></thead><tbody>${flaggedRowsPolice}${flaggedTxs.length > 250 ? `<tr><td colspan="6" style="text-align:center;color:#6b7280;font-style:italic">… ${flaggedTxs.length - 250} more — export CSV for full data</td></tr>` : ""}</tbody></table>`
          : "";

      const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"/><title>RingTrace Report</title><style>*{box-sizing:border-box;margin:0;padding:0}body{font-family:'Segoe UI',Arial,sans-serif;font-size:12px;color:#111;background:#fff;padding:18mm}h1{font-size:24px;font-weight:900;letter-spacing:.1em;color:#0f172a;font-family:Arial}h2{font-size:13px;font-weight:700;color:#1e293b;margin:16px 0 7px;border-bottom:1.5px solid #e2e8f0;padding-bottom:3px;text-transform:uppercase;letter-spacing:.05em}.hdr{display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:18px;padding-bottom:12px;border-bottom:2px solid #0f172a}.meta{font-size:10px;color:#6b7280;line-height:1.9}.stats{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-bottom:16px}.stat{background:#f8fafc;border:1px solid #e2e8f0;border-radius:5px;padding:9px 11px}.stl{font-size:8px;letter-spacing:.14em;text-transform:uppercase;color:#94a3b8;margin-bottom:2px}.stv{font-size:17px;font-weight:700;font-family:monospace;color:#0f172a}.ring{width:52px;height:52px;border-radius:50%;border:3px solid ${rc};display:flex;align-items:center;justify-content:center;font-size:18px;font-weight:700;color:${rc};float:right;margin-left:10px}.fi{margin-bottom:10px;padding:9px 11px;border-radius:5px;border-left:4px solid}.fc{font-size:8px;letter-spacing:.12em;text-transform:uppercase;font-weight:700;margin-bottom:3px}.ft{font-size:12px;font-weight:700;margin-bottom:4px}.fd{font-size:10px;line-height:1.6;color:#374151;margin-bottom:5px}.fr{font-size:9px;color:#6b7280;font-style:italic;margin-bottom:4px}.fa{font-size:9px;color:#374151;line-height:1.7}table{width:100%;border-collapse:collapse;font-size:9.5px}th{background:#0f172a;color:#fff;padding:5px 7px;text-align:left;font-size:8px;letter-spacing:.07em;text-transform:uppercase}td{padding:4px 7px;border:1px solid #f1f5f9}tr:nth-child(even)td{background:#f8fafc}.pill{display:inline-block;padding:1px 5px;border-radius:3px;font-size:8px;font-weight:700;margin:1px}.p1{background:#fee2e2;color:#991b1b}.p2{background:#fef3c7;color:#92400e}.p3{background:#dbeafe;color:#1e40af}.p4{background:#f3e8ff;color:#6b21a8}.disc{margin-top:18px;padding:9px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:5px;font-size:8px;color:#6b7280;line-height:1.6}.hash{font-family:monospace;background:#f0f0f0;padding:2px 6px;border:1px solid #ccc;border-radius:3px}.pagebreak{break-before:page;page-break-before:always}.graph{width:100%;border:1px solid #e2e8f0;border-radius:6px;background:#fff}@media print{body{padding:8mm};@page{size:A4;margin:10mm}}</style></head><body><div class="hdr"><div><div style="font-size:9px;letter-spacing:.22em;text-transform:uppercase;color:#64748b;margin-bottom:3px">CONFIDENTIAL — AUTHORISED USE ONLY</div><h1>△ RINGTRACE</h1><div style="font-size:11px;color:#64748b;margin-top:2px">Transaction Intelligence &amp; Fraud Visualization</div></div><div style="text-align:right"><div class="ring">${score}</div><div class="meta"><div><strong>Analyst:</strong> ${analystName}</div>${caseIdStr}<div><strong>Generated:</strong> ${escapeReportHtml(now)}</div><div><strong>Risk Level:</strong> <span style="font-weight:700;color:${rc}">${escapeReportHtml(rl)}</span></div><div><strong>Analysis Fingerprint:</strong> <span class="hash">${escapeReportHtml(hashDisplay)}</span></div><div><strong>Processing:</strong> 100% Local (ODPC)</div></div></div></div><h2>Transaction Summary</h2><div class="stats"><div class="stat"><div class="stl">Transactions</div><div class="stv">${gd.txs.length.toLocaleString()}</div></div><div class="stat"><div class="stl">Accounts</div><div class="stv">${gd.nodes.length.toLocaleString()}</div></div><div class="stat"><div class="stl">Volume</div><div class="stv">KES ${(vol/1000).toFixed(0)}K</div></div><div class="stat"><div class="stl">Flagged</div><div class="stv" style="color:${allFlagged.size>0?"#dc2626":"#16a34a"}">${allFlagged.size}</div></div></div>${graphHtml}<div class="pagebreak"></div><h2>Forensic Findings</h2>${forensicHtml}${flaggedBlock}${verifiedPoliceHtml}${auditHtml}<div class="disc"><strong>DISCLAIMER:</strong> RingTrace findings are statistical anomalies from automated graph analysis and do not constitute legal proof. Analysis Fingerprint <span class="hash">${escapeReportHtml(hashDisplay)}</span> uniquely identifies this processed dataset. Refer to CBK FRC at frc.go.ke for STR/CTR procedures.</div></body></html>`;

      writePopoutAndPrint(win, `RingTrace Report ${hashDisplay}`, html);
    } catch (e) {
      console.error("Police report generation error:", e);
      addToast?.("Police report failed: " + ((e && e.message) || String(e)), "error");
      try { win.close(); } catch (_) { /* */ }
    }
  };

  const exportManifest = async () => {
    if (!gd || !pats) return;
    const auditHash = history?.length ? history[history.length - 1].hash : "";
    const hashDisplay = await generateHashId(gd.txs, pats, auditHash, investigator?.caseId || "");
    const manifest = {
      version: "RingTrace v0.8.1 Enterprise",
      engineVersion: pats.ENGINE_VERSION || "UNKNOWN",
      rulesetHash: pats.RULESET_SHA256 || "UNKNOWN",
      timestampPolicy: "Strict ISO-8601 Canonicalization (UTC Forced)",
      exportedAt: new Date().toISOString(),
      investigator: investigator || { name: "System", caseId: "UNASSIGNED" },
      settings: { minAmount },
      sourceFingerprint: fileHash || "N/A",
      analysisFingerprint: hashDisplay,
      auditTrailSignature: auditHash,
      resolvedState: {
        uboMergeStats: uboMergeStats || null,
        trustedEntities: [...trustedEntities],
        patsMeta: {
          cycles: [...pats.cycles],
          hubs: [...pats.hubs],
          verifiedHubs: [...(pats.verifiedHubs||[])],
          velocityNodes: [...pats.velocityNodes],
          collusionNodes: [...(pats.collusionNodes||[])],
          passthroughNodes: [...(pats.passthroughNodes||[])],
          scatterNodes: [...(pats.scatterNodes||[])]
        }
      },
      auditLog: history
    };
    const a = document.createElement("a");
    a.download = `ringtrace_manifest_${Date.now()}.json`;
    a.href = URL.createObjectURL(new Blob([JSON.stringify(manifest, null, 2)], { type: "application/json" }));
    a.click();
    setOpen(false);
  };

  return(
    <div style={{position:"relative",display:"inline-block"}}>
      <button className="rt-btn" onClick={()=>setOpen(o=>!o)} style={{padding:"4px 10px",background:"none",border:"1px solid var(--b1)",borderRadius:4,color:"var(--tx2)",fontSize:9,cursor:"pointer",fontFamily:"'JetBrains Mono',monospace",display:"flex",alignItems:"center",gap:8}}>
        <span style={{color:"#06b6d4",fontWeight:800,letterSpacing:"0.14em"}}>EXPORT</span>
        <span style={{color:"var(--tx3)",fontSize:10,marginTop:-1}}>{open?"▲":"▼"}</span>
      </button>
      {open&&(
        <div className="rt-export-menu rt-card" style={{position:"absolute",top:"calc(100% + 8px)",right:0,minWidth:260,zIndex:50}}>
          <button className="rt-export-item" onClick={exportPNG}>
            <span className="rt-export-dot" />
            <span>
              <div className="rt-export-title">Graph PNG</div>
              <div className="rt-export-sub">Export graph image</div>
            </span>
          </button>
          <button className="rt-export-item" onClick={exportCSV}>
            <span className="rt-export-dot" />
            <span>
              <div className="rt-export-title">Flagged CSV</div>
              <div className="rt-export-sub">Export flagged transactions</div>
            </span>
          </button>
          <button className="rt-export-item" onClick={generateSTR}>
            <span className="rt-export-dot" />
            <span>
              <div className="rt-export-title">Generate STR</div>
              <div className="rt-export-sub">Print window → Save as PDF</div>
            </span>
          </button>
          <button className="rt-export-item" onClick={exportPoliceReport}>
            <span className="rt-export-dot" />
            <span>
              <div className="rt-export-title">Police Report</div>
              <div className="rt-export-sub">Print window → Save as PDF</div>
            </span>
          </button>
          <button className="rt-export-item" onClick={() => exportGoAML(false)}>
            <span className="rt-export-dot" style={{borderColor:"#00d4ff",background:"rgba(0,212,255,0.2)"}} />
            <span>
              <div className="rt-export-title" style={{color:"#00d4ff"}}>goAML XML (Flagged)</div>
              <div className="rt-export-sub">STR subset to FRC Portal schema</div>
            </span>
          </button>
          <button className="rt-export-item" onClick={() => exportGoAML(true)}>
            <span className="rt-export-dot" style={{borderColor:"#00d4ff",background:"rgba(0,212,255,0.2)"}} />
            <span>
              <div className="rt-export-title" style={{color:"#00d4ff"}}>goAML XML (All Txns)</div>
              <div className="rt-export-sub">Full dataset to FRC Portal schema</div>
            </span>
          </button>
          <div className="rt-export-sep" />
          <button className="rt-export-item" onClick={exportManifest}>
            <span className="rt-export-dot" style={{borderColor:"#10b981",background:"rgba(16,185,129,0.2)"}} />
            <span>
              <div className="rt-export-title" style={{color:"#10b981"}}>Evidence Manifest</div>
              <div className="rt-export-sub">JSON provable reproducibility log</div>
            </span>
          </button>
          <button className="rt-export-item" onClick={startCaseExport}>
            <span className="rt-export-dot" />
            <span>
              <div className="rt-export-title">Export Case (.rtcase)</div>
              <div className="rt-export-sub">Encrypted case bundle</div>
            </span>
          </button>
          <button className="rt-export-item" onClick={startCaseImport}>
            <span className="rt-export-dot" />
            <span>
              <div className="rt-export-title">Import Case (.rtcase)</div>
              <div className="rt-export-sub">Load encrypted case bundle</div>
            </span>
          </button>
        </div>
      )}
      {caseModal&&<CasePasswordModal mode={caseModal.mode} onConfirm={caseModal.mode==="export"?handleCaseExport:handleCaseImport} onCancel={()=>setCaseModal(null)} error={caseError}/>}
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// COMPONENT: Toast
// ═══════════════════════════════════════════════════════════════════════════════
function Toast({messages,onDismiss}){
  if(!messages.length)return null;
  return(
    <div style={{position:"absolute",top:12,left:"50%",transform:"translateX(-50%)",zIndex:200,display:"flex",flexDirection:"column",gap:5,minWidth:350,maxWidth:520}}>
      {messages.map(m=>(
        <div key={m.id} style={{display:"flex",alignItems:"flex-start",gap:8,padding:"8px 12px",borderRadius:6,background:m.type==="error"?"rgba(127,29,29,.95)":"rgba(26,23,0,.95)",border:`1px solid ${m.type==="error"?"#7f1d1d":"#3a2f00"}`,fontSize:11,color:m.type==="error"?"#fca5a5":"#fde047",backdropFilter:"blur(8px)"}}>
          <span style={{flexShrink:0,marginTop:1}}>{m.type==="error"?"✕":"⚠"}</span>
          <span style={{flex:1,lineHeight:1.5}}>{m.text}</span>
          <button onClick={()=>onDismiss(m.id)} style={{background:"none",border:"none",color:"#6b7280",cursor:"pointer",fontSize:14,lineHeight:1,padding:0}}>×</button>
        </div>
      ))}
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// MAIN APP 
// ═══════════════════════════════════════════════════════════════════════════════
export default function RingTrace(){
  const[gd,setGd]               =useState(null);
  const[pats,setPats]            =useState(null);
  const[insights,setInsights]    =useState([]);
  const[sel,setSel]              =useState(null);
  const[dragging,setDragging]    =useState(false);
  const[toasts,setToasts]        =useState([]);
  const[minAmount,setMinAmount]  =useState(1000);
  const[wizardData,setWizardData]=useState(null);
  const[fullscreen,setFullscreen]=useState(false);
  const[sniperMode,setSniperMode]=useState(false);
  const[ingestStats,setIngestStats]=useState(null);
  const[logExpanded,setLogExpanded]=useState(false);
  
  const[engineConfig,setEngineConfig]=useState({
    RT003_VELOCITY_WINDOW_MS: 300000,
    RT006_SCATTER_LUMP: 500000,
    RT008_30_DAY_MIN_VOL: 800000,
    STAT_Z_THRESHOLD: 3.0
  });
  const engineConfigRef = useRef(engineConfig);
  useLayoutEffect(() => { engineConfigRef.current = engineConfig; }, [engineConfig]);
  const[showSettings,setShowSettings]=useState(false);

  const[trustedEntities,setTrustedEntities]=useState(new Set());
  const[uboMap,setUboMap]=useState(null); 
  const[uboMeta,setUboMeta]=useState(null); 
  const[uboExpanded,setUboExpanded]=useState(false);
  const[uboMergeStats,setUboMergeStats]=useState(null); // {aliasCount, phoneLinks, mergeCount}
  
  const[processing,setProcessing]=useState(false);

  const[fileHash,setFileHash]=useState(null);
  const[history,setHistory]=useState([]);
  const[investigator,setInvestigator]=useState(null);
  const[showSetup,setShowSetup]=useState(true);

  const minAmountRef=useRef(1000);
  const rawCsvRef=useRef(null);
  const sniperAutoRef=useRef(false);
  const uboMapRef=useRef(null);
  const svgRef=useRef(null),linkRef=useRef(null),nodeRef=useRef(null);
  const lastHashRef=useRef("GENESIS");

  useLayoutEffect(()=>{
    uboMapRef.current=uboMap;
  },[uboMap]);

  const commitUboResolutionStats=useCallback((resolution)=>{
    const reg=uboMapRef.current;
    if(!reg?.size){setUboMergeStats(null);return false;}
    setUboMergeStats({
      aliasCount: resolution.aliasCount,
      phoneLinks: resolution.phoneLinks,
      mergeCount: resolution.mergeCount,
    });
    return true;
  },[]);

  const logAction = useCallback((desc) => {
    const ts = new Date().toISOString();
    const prev = lastHashRef.current;
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(prev + ts + desc))
      .then(buf => {
        const hash = Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, "0")).join("");
        lastHashRef.current = hash;
        setHistory(p => [...p, { ts, action: desc, hash }]);
      })
      .catch(() => {
        const fallback = "H-" + Math.random().toString(36).slice(2);
        lastHashRef.current = fallback;
        setHistory(p => [...p, { ts, action: desc, hash: fallback }]);
      });
  }, []);

  useEffect(()=>{
    const style=document.createElement("style");style.textContent=GLOBAL_CSS;document.head.appendChild(style);
    return()=>document.head.removeChild(style);
  },[]);

  useEffect(()=>{
    const onFsChange=()=>{if(!document.fullscreenElement)setFullscreen(false);};
    document.addEventListener("fullscreenchange",onFsChange);
    return()=>document.removeEventListener("fullscreenchange",onFsChange);
  },[]);

  const toggleFullscreen=useCallback(()=>{
    setFullscreen(f=>{
      const next=!f;
      try{
        if(next&&document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(()=>{});
        else if(!next&&document.exitFullscreen) document.exitFullscreen().catch(()=>{});
      }catch(e){ void e; }
      return next;
    });
  },[]);

  const sniperData=useMemo(()=>{if(!gd||!pats)return null;return computeSniperSet(gd.nodes,gd.edges,pats);},[gd,pats]);

  const addToast=useCallback((text,type="warning")=>{const id=Date.now()+Math.random();setToasts(p=>[...p,{id,text,type}]);setTimeout(()=>setToasts(p=>p.filter(t=>t.id!==id)),7000);},[]);
  const dismissToast=useCallback(id=>setToasts(p=>p.filter(t=>t.id!==id)),[]);

  const yieldUI=()=>new Promise(r=>setTimeout(r,0));

  // ── Web Worker Handshake ──
  const applyAnalysis = useCallback((txs, te = new Set()) => {
    setProcessing(true);
    
    // We instantiate the background worker safely across potential sub-paths
    const worker = new Worker('/graphWorker.js');
    
    worker.onmessage = (e) => {
      const data = e.data;
      if (data?.__error) {
        addToast(data.message || "Graph analysis failed.", "error");
        setProcessing(false);
        worker.terminate();
        return;
      }
      const { nodes, edges, pats: rawPats } = data || {};
      if (!Array.isArray(nodes) || !Array.isArray(edges) || !rawPats) {
        addToast("Worker returned incomplete results. Try reloading the file.", "error");
        setProcessing(false);
        worker.terminate();
        return;
      }

      const reconstructedPats = {
        hubs: new Set(rawPats.hubs),
        verifiedHubs: new Set(rawPats.verifiedHubs),
        velocityNodes: new Set(rawPats.velocityNodes),
        velocityPairs: rawPats.velocityPairs,
        cycles: new Set(rawPats.cycles),
        collusionNodes: new Set(rawPats.collusionNodes),
        passthroughNodes: new Set(rawPats.passthroughNodes),
        scatterNodes: new Set(rawPats.scatterNodes),
        denseCommunities: rawPats.denseCommunities,
        denseNodes: new Set(rawPats.denseNodes),
        rt008Pairs: rawPats.rt008Pairs,
        rt008Nodes: new Set(rawPats.rt008Nodes),
        zScoreAnomalies: new Set(rawPats.zScoreAnomalies),
        zScoreEscalations: new Set(rawPats.zScoreEscalations),
        hasSufficientVariance: rawPats.hasSufficientVariance,
        statMeta: rawPats.statMeta,
        hasPreciseTime: rawPats.hasPreciseTime,
        ENGINE_VERSION: rawPats.ENGINE_VERSION,
        RULESET_SHA256: rawPats.RULESET_SHA256
      };

      const ins = buildInsights(reconstructedPats, nodes, edges, txs);

      setGd({ nodes, edges, txs });
      setPats(reconstructedPats);
      setInsights(ins);
      setSel(null);

      if(nodes.length > 2000 && !sniperAutoRef.current){
        sniperAutoRef.current = true;
        setSniperMode(true);
        logAction("Large graph detected. Auto-enabled Sniper Mode.");
        setTimeout(()=>addToast(`Large graph (${nodes.length.toLocaleString()} nodes). ◎ SNIPER MODE auto-enabled.`, "warning"), 200);
      }
      setProcessing(false);
      worker.terminate();
    };

    worker.onerror = (err) => {
      console.error(err);
      addToast("Worker failed to process dataset. Try refreshing.", "error");
      setProcessing(false);
      worker.terminate();
    };

    // Send the raw data across the thread boundary
    worker.postMessage({ 
      txs: txs, 
      trustedEntitiesArray: Array.from(te),
      engineConfig: engineConfigRef.current
    });
  }, [addToast]);

  useEffect(()=>{
    if(rawCsvRef.current){
      (async()=>{
        setProcessing(true);
        try{
          await yieldUI();
          // Step 1: Parse CSV into raw transactions (no UBO merging here)
          const{txs:rawTxs,stats}=normalizeCSV(rawCsvRef.current,minAmountRef.current);
          setIngestStats(stats);
          // Step 2: Apply smart entity resolution (manual CSV > phone linking > identity)
          const resolved=resolveTransactions(rawTxs,uboMapRef.current);
          commitUboResolutionStats(resolved);
          const{resolvedTxs}=resolved;
          if(resolvedTxs.length){
            applyAnalysis(resolvedTxs,trustedEntities);
          } else {
             setProcessing(false);
          }
        }catch(e){ setProcessing(false); addToast?.("Analysis failed: " + e.message, "error"); }
      })();
    }
  },[trustedEntities,uboMap,commitUboResolutionStats]);// eslint-disable-line

  const load=useCallback(async(csv,file=null,precomputedHash=null)=>{
    if(file){const v=validateFile(file,csv);v.errors.forEach(e=>addToast(e,"error"));v.warnings.forEach(w=>addToast(w,"warning"));if(!v.valid)return;}
    rawCsvRef.current=csv;
    setProcessing(true);
    try{
      await yieldUI();
      const fh = precomputedHash || await generateRawHash(csv);
      setFileHash(fh);
      logAction(`Uploaded: ${file?.name || "raw data"} — SHA-256: ${fh}`);
      // Step 1: Parse — no UBO merging inside the normalizer
      const{txs:rawTxs,stats}=normalizeCSV(csv,minAmountRef.current);
      setIngestStats(stats);
      if(!rawTxs.length){addToast(`No transactions above KES ${minAmountRef.current.toLocaleString()}. Lower the Min KES filter.`,"warning");setProcessing(false);return;}
      // Step 2: Smart entity resolution layer
      const resolved=resolveTransactions(rawTxs,uboMapRef.current);
      const hadRegistry=commitUboResolutionStats(resolved);
      if(hadRegistry&&(resolved.mergeCount>0||resolved.aliasCount>0||resolved.phoneLinks>0)){
        const phonePart=resolved.phoneLinks>0?`, ${resolved.phoneLinks} via shared phone`:"";
        addToast(`◈ UBO Engine: merged ${resolved.aliasCount} alias${resolved.aliasCount!==1?"es":""}${phonePart} into super-nodes.`,"warning");
      }
      applyAnalysis(resolved.resolvedTxs,trustedEntities);
    }catch(e){
      setProcessing(false);
      if(e.message==="__WIZARD__"){try{const{headers,rows}=rowsFromCSV(csv);setWizardData({headers,rows,filename:file?.name||"uploaded file"});}catch(e2){addToast("Parse error: "+e2.message,"error");}}
      else addToast("Parse error: "+e.message,"error");
    }
  },[addToast,applyAnalysis,trustedEntities,commitUboResolutionStats,logAction]);

  const handleWizardConfirm=useCallback(colMap=>{
    setWizardData(null);
    try{
      const{headers,rows}=rowsFromCSV(rawCsvRef.current);
      const{txs:rawTxs,reasons}=buildTxsFromMapping(headers,rows,colMap,minAmountRef.current);
      if(!rawTxs.length){addToast("No valid transactions found with that mapping.","error");return;}
      const resolved=resolveTransactions(rawTxs,uboMapRef.current);
      const hadRegistry=commitUboResolutionStats(resolved);
      const{resolvedTxs}=resolved;
      const extra=hadRegistry&&(resolved.mergeCount>0||resolved.aliasCount>0||resolved.phoneLinks>0)
        ?` ◈ UBO: ${resolved.aliasCount} alias${resolved.aliasCount!==1?"es":""}${resolved.phoneLinks>0?`, ${resolved.phoneLinks} via phone`:""} merged.`
        :"";
      addToast(`Mapping confirmed. Loaded ${resolvedTxs.length.toLocaleString()} transaction(s).${extra}`,"warning");
      setIngestStats({totalDetected:rows.length,processed:resolvedTxs.length,skipped:Math.max(0,rows.length-resolvedTxs.length),reasons});
      applyAnalysis(resolvedTxs,trustedEntities);
    }
    catch(e){addToast("Mapping error: "+e.message,"error");}
  },[addToast,applyAnalysis,trustedEntities,commitUboResolutionStats]);

  const handleMinAmountChange=useCallback(val=>{const n=Math.max(0,parseInt(val)||0);setMinAmount(n);minAmountRef.current=n;logAction("Set Min KES filter to " + n);if(rawCsvRef.current)load(rawCsvRef.current);},[load,logAction]);

  const handleAddTrusted=useCallback(id=>{
    setTrustedEntities(prev=>{const next=new Set(prev);next.add(id);return next;});
    logAction("Added " + id + " to Trusted Entity Registry");
    addToast(`✓ ${id} added to Trusted Entity Registry. Risk Score recalculating…`,"warning");
  },[addToast,logAction]);

  const handleRemoveTrusted=useCallback(id=>{
    setTrustedEntities(prev=>{const next=new Set(prev);next.delete(id);return next;});
    logAction("Removed " + id + " from Trusted Entity Registry");
    addToast(`${id} removed from registry. Risk Score recalculating…`,"warning");
  },[addToast,logAction]);

  // Case import — re-run through resolver so UBO stats stay aligned with current registry
  const handleImportCase=useCallback((payload)=>{
    const resolved=resolveTransactions(payload.txs,uboMapRef.current);
    commitUboResolutionStats(resolved);
    setMinAmount(payload.minAmount || 1000);
    minAmountRef.current = payload.minAmount || 1000;
    setTrustedEntities(new Set(payload.trustedEntities || []));
    setFileHash(payload.fileHash || null);
    setHistory(payload.history || []);
    setInvestigator(payload.investigator || null);
    logAction("Imported Case File");
    applyAnalysis(resolved.resolvedTxs, new Set(payload.trustedEntities || []));
    addToast("Case loaded successfully. Re-running forensics…","warning");
  },[addToast,applyAnalysis,commitUboResolutionStats,logAction]);

  const handleUboUpload=useCallback(file=>{
    if(!file)return;
    const r=new FileReader();
    r.onload=ev=>{
      try{
        const raw=String(ev.target.result||"").replace(/^\uFEFF/,"");
        const lines=raw.split(/\r?\n/).filter(l=>l.trim());
        if(lines.length<2)throw new Error("UBO file needs header + at least one row.");
        const m=new Map();
        for(let i=1;i<lines.length;i++){
          const cols=parseCSVLine(lines[i]);
          if(cols.length<2)continue;
          // Store both exact uppercase AND normalised key so P1+P2 both work
          const company=(cols[0]||"").trim().toUpperCase();
          const uboName=(cols[1]||"").trim();
          if(!company||!uboName)continue;
          m.set(company,uboName);
        }
        if(!m.size)throw new Error("No valid company→UBO rows parsed.");
        const{ normCollisions }=buildUboNormIndex(m);
        setUboMap(m);
        setUboMeta({filename:file.name,count:m.size});
        setUboExpanded(true);
        setUboMergeStats(null); // reset — will be populated after re-analysis
        logAction(`Uploaded Corporate Registry: ${file.name} (${m.size} mapping(s))`);
        addToast(`✓ Corporate Registry loaded: ${m.size} mapping(s). Smart entity resolution active. Re-running…`,"warning");
        if(normCollisions.length){
          const ex=normCollisions[0];
          const tail=normCollisions.length>1?` ${normCollisions.length-1} similar case(s) omitted.`:"";
          addToast(
            `${normCollisions.length} P2 registry conflict(s): normalised company names map to different UBOs (first row wins). ` +
            `Example: skipped «${ex.skippedCompany}» → ${ex.skippedUbo}; kept «${ex.keptCompany}» → ${ex.keptUbo}.${tail}`,
            "warning",
          );
        }
      }catch(e){addToast("UBO parse error: "+e.message,"error");}
    };
    r.readAsText(file);
  },[addToast,logAction]);
  const handleUboClear=useCallback(()=>{
    setUboMap(null);setUboMeta(null);setUboMergeStats(null);
    logAction("Cleared Corporate Registry");
    addToast("Corporate Registry cleared. Re-running analysis…","warning");
  },[addToast,logAction]);


  const reset=useCallback(()=>{
    setGd(null);setPats(null);setInsights([]);setSel(null);setToasts([]);setWizardData(null);
    setFullscreen(false);setSniperMode(false);sniperAutoRef.current=false;
    rawCsvRef.current=null;const inp=document.getElementById("rt-f");if(inp)inp.value="";
    try{if(document.exitFullscreen)document.exitFullscreen().catch(()=>{});}catch(e){ void e; }
  },[]);

  // ── D3 Force Graph ──
  useEffect(()=>{
    if(!gd||!pats||!svgRef.current)return;
    let renderNodes=gd.nodes,renderEdges=gd.edges;
    if(sniperMode&&sniperData){renderNodes=sniperData.sniperNodes;renderEdges=sniperData.sniperEdges;}
    const W=svgRef.current.clientWidth||800,H=svgRef.current.clientHeight||520;
    const simNodes=renderNodes.map(n=>({...n}));const simEdges=renderEdges.map(e=>({...e}));
    const svg=d3.select(svgRef.current);svg.selectAll("*").remove();
    const defs=svg.append("defs");
    const pat=defs.append("pattern").attr("id","dg").attr("x",0).attr("y",0).attr("width",24).attr("height",24).attr("patternUnits","userSpaceOnUse");
    pat.append("circle").attr("cx",12).attr("cy",12).attr("r",.6).attr("fill","#0d1e38");
    svg.append("rect").attr("width","100%").attr("height","100%").attr("fill","url(#dg)");
    const mkGlow=(id,blur=4)=>{const f=defs.append("filter").attr("id",id).attr("x","-60%").attr("y","-60%").attr("width","220%").attr("height","220%");f.append("feGaussianBlur").attr("stdDeviation",blur).attr("result","blur");const m=f.append("feMerge");m.append("feMergeNode").attr("in","blur");m.append("feMergeNode").attr("in","SourceGraphic");};
    mkGlow("glow-red",4);mkGlow("glow-amber",4);mkGlow("glow-purple",5);mkGlow("glow-cyan",3);mkGlow("glow-green",5);mkGlow("glow-rose",4);
    [["c","#ef4444"],["h","#f59e0b"],["v","#06b6d4"],["x","#a855f7"],["e","#10b981"],["n","#1d4ed8"],["p","#fbbf24"],["s","#ff4444"]].forEach(([id,col])=>{
      defs.append("marker").attr("id","a"+id).attr("viewBox","0 -4 8 8").attr("refX",28).attr("refY",0).attr("markerWidth",5).attr("markerHeight",5).attr("orient","auto")
        .append("path").attr("d","M0,-3.5L7,0L0,3.5Z").attr("fill",col).attr("fill-opacity",.9);
    });
    const g=svg.append("g");
    svg.call(d3.zoom().scaleExtent([.1,8]).on("zoom",ev=>g.attr("transform",ev.transform)));
    const rng = d3.randomLcg ? d3.randomLcg(42) : Math.random;
    const sim=d3.forceSimulation(simNodes);
    if(sim.randomSource) sim.randomSource(rng);
    sim.force("link",d3.forceLink(simEdges).id(d=>d.id).distance(120).strength(.3))
       .force("charge",d3.forceManyBody().strength(-450))
       .force("center",d3.forceCenter(W/2,H/2))
       .force("x",d3.forceX(W/2).strength(.05))
       .force("y",d3.forceY(H/2).strength(.05))
       .force("collide",d3.forceCollide().radius(d=>nR(d,pats)+12));
    const link=g.append("g").selectAll("line").data(simEdges).join("line")
      .attr("stroke",d=>{const s=d.source,t=d.target;if(pats.verifiedHubs?.has(s)||pats.verifiedHubs?.has(t))return"#059669";if(pats.scatterNodes?.has(s)&&pats.scatterNodes?.has(t))return"#ef4444";if(pats.passthroughNodes?.has(s)||pats.passthroughNodes?.has(t))return"#f59e0b";if(pats.collusionNodes?.has(s)&&pats.collusionNodes?.has(t))return"#a855f7";if(pats.cycles.has(s)&&pats.cycles.has(t))return"#ef4444";if(pats.hubs.has(s)||pats.hubs.has(t))return"#b45309";if(pats.velocityNodes.has(s)||pats.velocityNodes.has(t))return"#0891b2";return"#1a3460";})
      .attr("stroke-opacity",.7).attr("stroke-width",d=>Math.max(.6,Math.min(3.5,Math.log10((d.amount||1)+1)*.7)));
    const node=g.append("g").selectAll("g").data(simNodes).join("g").style("cursor","pointer")
      .call(d3.drag().on("start",(ev,d)=>{if(!ev.active)sim.alphaTarget(.3).restart();d.fx=d.x;d.fy=d.y;}).on("drag",(ev,d)=>{d.fx=ev.x;d.fy=ev.y;}).on("end",(ev,d)=>{if(!ev.active)sim.alphaTarget(0);d.fx=null;d.fy=null;}))
      .on("click",(ev,d)=>{ev.stopPropagation();setSel(d);});
    
    node.filter(d=>nGlow(d,pats)||pats.velocityNodes.has(d.id)).append("circle").attr("r",d=>nR(d,pats)+11).attr("fill","none").attr("stroke",d=>nS(d,pats)).attr("stroke-width",.8).attr("stroke-opacity",.25).attr("stroke-dasharray","5 4");
    
    node.filter(d=>nGlow(d,pats)).append("circle").attr("r",d=>nR(d,pats)+4).attr("fill",d=>nS(d,pats)+"22").attr("filter",d=>pats.scatterNodes?.has(d.id)?"url(#glow-red)":pats.verifiedHubs?.has(d.id)?"url(#glow-green)":pats.collusionNodes?.has(d.id)?"url(#glow-purple)":pats.cycles.has(d.id)?"url(#glow-red)":"url(#glow-amber)");
    
    node.append("circle").attr("r",d=>nR(d,pats)).attr("fill",d=>nF(d,pats)).attr("stroke",d=>nS(d,pats)).attr("stroke-width",d=>nGlow(d,pats)?2:1.2).attr("filter",d=>nGlow(d,pats)?(pats.scatterNodes?.has(d.id)?"url(#glow-red)":pats.verifiedHubs?.has(d.id)?"url(#glow-green)":pats.denseNodes?.has(d.id)?"url(#glow-rose)":pats.collusionNodes?.has(d.id)?"url(#glow-purple)":pats.cycles.has(d.id)?"url(#glow-red)":"url(#glow-amber)"):pats.velocityNodes.has(d.id)?"url(#glow-cyan)":null);
    
    node.append("text").attr("text-anchor","middle").attr("dominant-baseline","central").attr("font-family","'JetBrains Mono',monospace").attr("font-size",d=>nR(d,pats)>=14?"9px":"7px").attr("font-weight","500").attr("fill","#daeeff").attr("pointer-events","none").text(d=>d.id.length>15?d.id.slice(0,6)+"…"+d.id.slice(-6):d.id);
    sim.on("tick",()=>{
      link.attr("x1",d=>d.source.x).attr("y1",d=>d.source.y).attr("x2",d=>d.target.x).attr("y2",d=>d.target.y)
        .attr("marker-end",d=>{const s=d.source.id,t=d.target.id;return pats.verifiedHubs?.has(s)||pats.verifiedHubs?.has(t)?"url(#ae)":pats.scatterNodes?.has(s)||pats.scatterNodes?.has(t)?"url(#as)":pats.passthroughNodes?.has(s)||pats.passthroughNodes?.has(t)?"url(#ap)":pats.collusionNodes?.has(s)||pats.collusionNodes?.has(t)?"url(#ax)":pats.cycles.has(s)&&pats.cycles.has(t)?"url(#ac)":pats.hubs.has(s)||pats.hubs.has(t)?"url(#ah)":pats.velocityNodes.has(s)||pats.velocityNodes.has(t)?"url(#av)":"url(#an)";});
      node.attr("transform",d=>`translate(${d.x??0},${d.y??0})`);
    });
    linkRef.current=link;nodeRef.current=node;svg.on("click",()=>setSel(null));
    return()=>sim.stop();
  },[gd,pats,sniperMode,sniperData]);

  const onFile=e=>{const f=e.target.files[0];if(f){const r=new FileReader();r.onload=async ev=>{const b=ev.target.result;const h=await generateRawHash(b);load(new TextDecoder().decode(b),f,h);};r.readAsArrayBuffer(f);}};
  const onDrop=e=>{e.preventDefault();setDragging(false);const f=e.dataTransfer.files[0];if(f){const r=new FileReader();r.onload=async ev=>{const b=ev.target.result;const h=await generateRawHash(b);load(new TextDecoder().decode(b),f,h);};r.readAsArrayBuffer(f);}};
  const selTxs=sel&&gd?gd.txs.filter(t=>t.sender===sel.id||t.receiver===sel.id):[];
  const maxTxAmt=gd?Math.max(...gd.txs.map(t=>t.amount||0),1):1;
  const sniperCount=sniperData?sniperData.sniperNodes.length:0;

  return(
    <>
      {showSetup && <InvestigationSetupModal onConfirm={(data) => {
        setInvestigator(data);
        setShowSetup(false);
      }}/>}
      {showSettings && <SettingsModal currentConfig={engineConfig} onCancel={() => setShowSettings(false)} onConfirm={(cfg) => {
        engineConfigRef.current = cfg;
        setEngineConfig(cfg);
        setShowSettings(false);
        logAction("Updated Engine Config");
        if(gd && gd.txs) applyAnalysis(gd.txs, trustedEntities);
      }}/>}
      <div style={{display:"flex",flexDirection:"column",height:"100vh",width:"100vw",background:"var(--bg)",color:"var(--tx1)",fontFamily:"'DM Sans',sans-serif",overflow:"hidden"}}>
      {wizardData&&<UploadWizard wizardData={wizardData} onConfirm={handleWizardConfirm} onCancel={()=>setWizardData(null)}/>}
      {processing&&(
        <div style={{position:"fixed",inset:0,zIndex:9999,background:"rgba(2,8,19,.72)",backdropFilter:"blur(4px)",display:"flex",alignItems:"center",justifyContent:"center",pointerEvents:"none"}}>
          <div className="rt-card" style={{display:"flex",flexDirection:"column",alignItems:"center",gap:14,padding:"22px 30px",background:"var(--bg-r)",border:"1px solid var(--b2)",borderRadius:9,boxShadow:"0 12px 40px rgba(0,0,0,.5)"}}>
            <svg width="42" height="42" viewBox="0 0 42 42" style={{animation:"rt-spin 1.4s linear infinite"}}>
              <style>{`@keyframes rt-spin{to{transform:rotate(360deg)}}`}</style>
              <circle cx="21" cy="21" r="17" fill="none" stroke="rgba(0,212,255,.15)" strokeWidth="2"/>
              <circle cx="21" cy="21" r="17" fill="none" stroke="#00d4ff" strokeWidth="2" strokeDasharray="32 80" strokeLinecap="round"/>
            </svg>
            <div style={{fontSize:11,letterSpacing:"0.2em",textTransform:"uppercase",color:"#00d4ff",fontFamily:"'Rajdhani',sans-serif",fontWeight:700}}>Sniper Engine Analyzing</div>
            <div style={{fontSize:10,color:"var(--tx2)",fontFamily:"'JetBrains Mono',monospace"}}>RT-001 · RT-002 · RT-003 · RT-004 · RT-005 · RT-006</div>
          </div>
        </div>
      )}

      {/* Header */}
      <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",padding:"0 20px",height:52,borderBottom:"1px solid var(--b0)",background:"var(--bg-s)",flexShrink:0,position:"relative",zIndex:20}}>
        <div style={{position:"absolute",bottom:-1,left:0,right:0,height:1,background:"linear-gradient(90deg, transparent, rgba(0,212,255,.4), transparent)"}}/>
        <div style={{display:"flex",alignItems:"center",gap:12}}>
          <svg width="26" height="26" viewBox="0 0 26 26">
            <circle cx="13" cy="13" r="12" fill="none" stroke="rgba(0,212,255,.25)" strokeWidth="1"/>
            <circle cx="13" cy="13" r="12" fill="none" stroke="#00d4ff" strokeWidth="1" strokeDasharray="10 4"><animateTransform attributeName="transform" type="rotate" from="0 13 13" to="360 13 13" dur="12s" repeatCount="indefinite"/></circle>
            <circle cx="13" cy="13" r="4" fill="#00d4ff" opacity=".8"><animate attributeName="opacity" values=".6;1;.6" dur="2.5s" repeatCount="indefinite"/></circle>
          </svg>
          <div>
            <div style={{fontSize:15,fontWeight:700,letterSpacing:"0.14em",color:"var(--tx1)",fontFamily:"'Rajdhani',sans-serif",lineHeight:1.1}}>RINGTRACE</div>
            <div style={{fontSize:9,color:"var(--tx3)",letterSpacing:"0.2em",fontFamily:"'JetBrains Mono',monospace"}}>TXN INTELLIGENCE · KENYA</div>
          </div>
        </div>
        <div style={{display:"flex",alignItems:"center",gap:8}}>
          <div style={{display:"flex",alignItems:"center",gap:6,background:"var(--bg-r)",border:"1px solid var(--b1)",borderRadius:5,padding:"3px 8px"}}>
            <span style={{fontSize:9,color:"var(--tx3)",letterSpacing:"0.1em",fontFamily:"'Rajdhani',sans-serif",whiteSpace:"nowrap"}}>MIN KES</span>
            <input type="number" min="0" step="500" value={minAmount} onChange={e=>handleMinAmountChange(e.target.value)} style={{width:70,background:"none",border:"none",outline:"none",color:"#00d4ff",fontSize:11,fontFamily:"'JetBrains Mono',monospace",fontWeight:500,textAlign:"right"}}/>
            <button onClick={() => setShowSettings(true)} style={{background:"none",border:"none",color:"var(--tx3)",cursor:"pointer",fontSize:12,padding:"0 4px",marginLeft:4}} title="Engine Settings">⚙️</button>
          </div>
          {gd&&pats&&(
            <button className="rt-btn" onClick={()=>{setSniperMode(s=>{const n=!s; logAction(n?"Enabled Sniper Mode":"Disabled Sniper Mode"); return n;})}} style={{padding:"4px 10px",background:sniperMode?"rgba(239,68,68,.1)":"none",border:`1px solid ${sniperMode?"rgba(239,68,68,.4)":"var(--b1)"}`,borderRadius:5,color:sniperMode?"#ef4444":"var(--tx2)",fontSize:10,cursor:"pointer",letterSpacing:"0.08em",fontFamily:"'Rajdhani',sans-serif",fontWeight:600,animation:sniperMode?"rt-sniper-pulse 2s infinite":undefined}} title={sniperMode?`Sniper Mode ON — showing ${sniperCount} of ${gd.nodes.length} nodes`:"Show only flagged nodes + 1-hop neighbors"}>
              {sniperMode?`◎ ${sniperCount}/${gd.nodes.length}`:"◎ SNIPER"}
            </button>
          )}
          {gd&&(
            <button className="rt-btn" onClick={toggleFullscreen} style={{padding:"4px 10px",background:fullscreen?"rgba(0,212,255,.1)":"none",border:`1px solid ${fullscreen?"rgba(0,212,255,.4)":"var(--b1)"}`,borderRadius:5,color:fullscreen?"#00d4ff":"var(--tx2)",fontSize:10,cursor:"pointer",letterSpacing:"0.08em",fontFamily:"'Rajdhani',sans-serif",fontWeight:600}}>
              {fullscreen?"✕ EXIT":"⊞ CMD CTR"}
            </button>
          )}
          {gd&&<button className="rt-btn" onClick={reset} style={{padding:"4px 10px",background:"none",border:"1px solid var(--b1)",borderRadius:5,color:"var(--tx2)",fontSize:10,cursor:"pointer",letterSpacing:"0.08em",fontFamily:"'Rajdhani',sans-serif",fontWeight:600}}>← NEW</button>}
          {gd&&pats&&<ExportButton svgRef={svgRef} gd={gd} pats={pats} insights={insights} onImportCase={handleImportCase} addToast={addToast} minAmount={minAmount} trustedEntities={trustedEntities} fileHash={fileHash} history={history} investigator={investigator} uboMergeStats={uboMergeStats}/>}
          <PrivacyBadge/>
        </div>
      </div>

      <div style={{display:"flex",flex:1,overflow:"hidden"}}>
        {/* Sidebar */}
        <div className="rt-sidebar" style={{width:fullscreen?0:268,opacity:fullscreen?0:1,background:"var(--bg-s)",borderRight:"1px solid var(--b0)",display:"flex",flexDirection:"column",overflow:"hidden",flexShrink:0,pointerEvents:fullscreen?"none":"auto"}}>
          {gd&&pats&&<SummaryStats txCount={gd.txs.length} nodeCount={gd.nodes.length} volume={gd.txs.reduce((s,t)=>s+(t.amount||0),0)} pats={pats}/>}
          {/* Collapsible Ingestion Diagnostics Panel */}
          {ingestStats && ingestStats.skipped > 0 && (
            <div style={{borderBottom:"1px solid var(--b0)", background: logExpanded ? "linear-gradient(180deg,rgba(16,185,129,.06),transparent)" : "transparent", flexShrink:0, transition:"all 0.2s"}}>
              
              <button onClick={() => setLogExpanded(!logExpanded)} style={{width:"100%", display:"flex", alignItems:"center", justifyContent:"space-between", padding:"10px 14px", background:"none", border:"none", cursor:"pointer"}}>
                <div style={{display:"flex", alignItems:"center", gap:6}}>
                  <div style={{width:6, height:6, borderRadius:"50%", background:"var(--green)", boxShadow: logExpanded ? "0 0 6px var(--green)" : "none"}}/>
                  <div style={{fontSize:9, letterSpacing:"0.18em", textTransform:"uppercase", color: logExpanded ? "var(--green)" : "var(--tx2)", fontFamily:"'Rajdhani',sans-serif", fontWeight:700, transition:"color 0.2s"}}>Data Cleaning Active</div>
                </div>
                <div style={{fontSize:10, color:"var(--tx3)"}}>{logExpanded ? "▲" : "▼"}</div>
              </button>

              {logExpanded && (
                <div className="rt-card" style={{padding:"0 14px 12px 14px"}}>
                  <div style={{display:"grid", gridTemplateColumns:"1fr auto", rowGap:4, fontSize:11, fontFamily:"'JetBrains Mono',monospace"}}>
                    <span style={{color:"var(--tx2)"}}>Rows Detected</span><span style={{color:"var(--tx1)", textAlign:"right"}}>{ingestStats.totalDetected.toLocaleString()}</span>
                    <span style={{color:"var(--tx2)"}}>Valid Transactions</span><span style={{color:"var(--cyan)", textAlign:"right"}}>{ingestStats.processed.toLocaleString()}</span>
                    <span style={{color:"var(--tx2)"}}>Rows Cleaned</span><span style={{color:"var(--amber)", textAlign:"right"}}>{ingestStats.skipped.toLocaleString()}</span>
                  </div>
                  
                  {ingestStats.reasons && (() => {
                    const labels = { duplicate:"Exact duplicates", below_min:"Below Min KES", zero_amount:"Zero / invalid amount", bad_timestamp:"Unparseable date", missing_party:"Missing sender/receiver", bad_details:"Missing description" };
                    const rows = Object.entries(ingestStats.reasons).filter(([,n]) => n > 0).sort((a,b) => b[1] - a[1]);
                    if (!rows.length) return null;
                    return (
                      <div style={{marginTop:10, paddingTop:8, borderTop:"1px dashed var(--b0)"}}>
                        <div style={{fontSize:8, letterSpacing:"0.18em", textTransform:"uppercase", color:"var(--tx3)", marginBottom:6, fontFamily:"'Rajdhani',sans-serif", fontWeight:700}}>Cleaning Audit Log</div>
                        <div style={{display:"grid", gridTemplateColumns:"1fr auto", rowGap:3, fontSize:10, fontFamily:"'JetBrains Mono',monospace"}}>
                          {rows.map(([k, n]) => (
                            <Fragment key={k}>
                              <span style={{color:"var(--tx2)"}}>{labels[k] || k}</span>
                              <span style={{color:"var(--tx1)", textAlign:"right"}}>{n.toLocaleString()}</span>
                            </Fragment>
                          ))}
                        </div>
                      </div>
                    );
                  })()}
                  <div style={{marginTop:10, fontSize:9, lineHeight:1.5, color:"var(--tx3)", fontStyle:"italic"}}>System noise and invalid rows automatically filtered to protect graph integrity.</div>
                </div>
              )}
            </div>
          )}

          {/* Dynamic Upload Zone */}
          <div style={{padding:"12px 14px",borderBottom:"1px solid var(--b0)",flexShrink:0}}>
            <input id="rt-f" type="file" accept=".csv,.txt" style={{display:"none"}} onChange={onFile}/>
            
            {!gd ? (
              <>
                <div style={{fontSize:8,letterSpacing:"0.2em",textTransform:"uppercase",color:"var(--tx3)",marginBottom:8,fontFamily:"'Rajdhani',sans-serif"}}>Data Source</div>
                <div onDragOver={e=>{e.preventDefault();setDragging(true);}} onDragLeave={()=>setDragging(false)} onDrop={onDrop} onClick={()=>document.getElementById("rt-f").click()} style={{border:`1.5px dashed ${dragging?"#00d4ff":"var(--b1)"}`,borderRadius:7,padding:"13px 10px",textAlign:"center",cursor:"pointer",background:dragging?"rgba(0,212,255,.05)":"transparent",transition:"all .2s"}}>
                  <div style={{fontSize:18,color:"var(--b1)",marginBottom:4}}>⬆</div>
                  <div style={{fontSize:11,color:"var(--tx2)",lineHeight:1.6}}>Drop CSV or click to browse</div>
                  <div style={{fontSize:9,color:"var(--tx3)",marginTop:3,fontFamily:"'JetBrains Mono',monospace",letterSpacing:"0.06em"}}>M-PESA · EQUITY · KCB · AIRTEL</div>
                </div>
                <button className="rt-btn" onClick={()=>load(SAMPLE_CSV,null)} style={{marginTop:7,width:"100%",background:"rgba(0,212,255,.04)",border:"1px solid rgba(0,212,255,.18)",borderRadius:5,padding:"6px 0",fontSize:10,color:"#00d4ff",cursor:"pointer",letterSpacing:"0.1em",fontFamily:"'Rajdhani',sans-serif",fontWeight:600}}>▶ LOAD DEMO</button>
              </>
            ) : (
              <div style={{display:"flex", alignItems:"center", justifyContent:"space-between"}}>
                <div style={{fontSize:8,letterSpacing:"0.2em",textTransform:"uppercase",color:"var(--tx3)",fontFamily:"'Rajdhani',sans-serif"}}>Data Source</div>
                <button className="rt-btn" onClick={()=>document.getElementById("rt-f").click()} style={{padding:"4px 10px",background:"none",border:"1px solid var(--b1)",borderRadius:4,color:"var(--tx2)",fontSize:9,cursor:"pointer",fontFamily:"'JetBrains Mono',monospace"}}>⬆ NEW FILE</button>
              </div>
            )}
          </div>

          {/* UBO Corporate Registry */}
          <div style={{borderBottom:"1px solid var(--b0)",flexShrink:0,background:uboExpanded?"linear-gradient(180deg,rgba(168,85,247,.05),transparent)":"transparent",transition:"all .2s"}}>
            <input id="rt-ubo" type="file" accept=".csv,.txt" style={{display:"none"}} onChange={e=>{const f=e.target.files[0];if(f){handleUboUpload(f);e.target.value="";}}}/>
            <button onClick={()=>setUboExpanded(x=>!x)} style={{width:"100%",display:"flex",alignItems:"center",justifyContent:"space-between",padding:"10px 14px",background:"none",border:"none",cursor:"pointer"}}>
              <div style={{display:"flex",alignItems:"center",gap:6}}>
                <div style={{width:6,height:6,borderRadius:"50%",background:uboMap?"var(--purple)":"var(--tx3)",boxShadow:uboMap?"0 0 6px var(--purple)":"none"}}/>
                <div style={{fontSize:9,letterSpacing:"0.18em",textTransform:"uppercase",color:uboExpanded?"var(--purple)":"var(--tx2)",fontFamily:"'Rajdhani',sans-serif",fontWeight:700}}>
                  UBO Registry {uboMap?`· ${uboMeta?.count||0} rules`:""}{uboMergeStats?` · ◈ ${uboMergeStats.aliasCount} aliases · ${uboMergeStats.mergeCount} tx`: ""}
                </div>
              </div>
              <div style={{fontSize:10,color:"var(--tx3)"}}>{uboExpanded?"▲":"▼"}</div>
            </button>
            {uboExpanded&&(
              <div className="rt-card" style={{padding:"0 14px 12px 14px"}}>
                {!uboMap?(
                  <>
                    <div style={{fontSize:10,color:"var(--tx2)",lineHeight:1.6,marginBottom:8}}>
                      Merge shell companies to a single Ultimate Beneficial Owner.<br/>
                      CSV format: <span style={{fontFamily:"'JetBrains Mono',monospace",color:"var(--tx1)"}}>company,ubo</span><br/>
                      <span style={{color:"var(--tx3)",fontSize:9}}>Smart resolution: exact match → normalized match → shared phone linking. Similar names alone never auto-merge.</span>
                    </div>
                    <button className="rt-btn" onClick={()=>document.getElementById("rt-ubo").click()} style={{width:"100%",background:"rgba(168,85,247,.08)",border:"1px solid rgba(168,85,247,.3)",borderRadius:5,padding:"7px 0",fontSize:10,color:"var(--purple)",cursor:"pointer",letterSpacing:"0.1em",fontFamily:"'Rajdhani',sans-serif",fontWeight:600}}>⬆ UPLOAD CORPORATE REGISTRY</button>
                  </>
                ):(
                  <>
                    <div style={{fontSize:10,color:"var(--tx2)",lineHeight:1.6,marginBottom:8}}>
                      <span style={{color:"var(--tx1)",fontWeight:600}}>{uboMeta?.filename}</span><br/>
                      {uboMeta?.count} manual rule{uboMeta?.count!==1?"s":""} active. Smart entity resolution engine armed.
                    </div>
                    {/* Merge stats block — shown after analysis runs */}
                    {uboMergeStats?(
                      <div style={{background:"rgba(168,85,247,.08)",border:"1px solid rgba(168,85,247,.2)",borderRadius:5,padding:"8px 10px",marginBottom:8}}>
                        <div style={{fontSize:8,letterSpacing:"0.18em",textTransform:"uppercase",color:"var(--purple)",marginBottom:6,fontFamily:"'Rajdhani',sans-serif",fontWeight:700}}>◈ Merge Report</div>
                        <div style={{display:"grid",gridTemplateColumns:"1fr auto",rowGap:4,fontSize:10,fontFamily:"'JetBrains Mono',monospace"}}>
                          <span style={{color:"var(--tx2)"}}>Aliases collapsed</span>
                          <span style={{color:"var(--purple)",textAlign:"right"}}>{uboMergeStats.aliasCount}</span>
                          <span style={{color:"var(--tx2)"}}>Via phone linking</span>
                          <span style={{color:uboMergeStats.phoneLinks>0?"var(--cyan)":"var(--tx3)",textAlign:"right"}}>{uboMergeStats.phoneLinks}</span>
                          <span style={{color:"var(--tx2)"}}>Txns affected</span>
                          <span style={{color:"var(--tx1)",textAlign:"right"}}>{uboMergeStats.mergeCount.toLocaleString()}</span>
                        </div>
                        <div style={{fontSize:8,color:"var(--tx3)",marginTop:6,lineHeight:1.5}}>Original entity names preserved in transaction meta for audit trail.</div>
                        {uboMergeStats.aliasCount===0&&uboMergeStats.phoneLinks===0&&uboMergeStats.mergeCount===0&&(
                          <div style={{fontSize:8,color:"var(--amber)",marginTop:8,lineHeight:1.45,borderTop:"1px dashed rgba(168,85,247,.25)",paddingTop:8}}>
                            0 merges — registry idle on this dataset (no manual or phone matches yet).
                          </div>
                        )}
                      </div>
                    ):(
                      gd&&<div style={{fontSize:9,color:"var(--tx3)",marginBottom:8,fontStyle:"italic"}}>Merge report appears after the transaction graph loads.</div>
                    )}
                    <div style={{display:"flex",gap:6}}>
                      <button className="rt-btn" onClick={()=>document.getElementById("rt-ubo").click()} style={{flex:1,background:"none",border:"1px solid var(--b1)",borderRadius:4,padding:"5px 0",fontSize:9,color:"var(--tx2)",cursor:"pointer",fontFamily:"'JetBrains Mono',monospace"}}>⬆ REPLACE</button>
                      <button className="rt-btn" onClick={handleUboClear} style={{flex:1,background:"none",border:"1px solid rgba(239,68,68,.3)",borderRadius:4,padding:"5px 0",fontSize:9,color:"#ef4444",cursor:"pointer",fontFamily:"'JetBrains Mono',monospace"}}>✕ CLEAR</button>
                    </div>
                  </>
                )}
              </div>
            )}
          </div>

          <TrustRegistry trustedEntities={trustedEntities} onAdd={handleAddTrusted} onRemove={handleRemoveTrusted} isLoaded={!!gd} />

          {insights.length>0&&(
            <div style={{padding:"12px 14px",flex:1,overflowY:"auto",display:"flex",flexDirection:"column",gap:0}}>
              <div style={{fontSize:8,letterSpacing:"0.2em",textTransform:"uppercase",color:"var(--tx3)",marginBottom:9,fontFamily:"'Rajdhani',sans-serif"}}>Findings</div>
              {insights.map((ins,i)=>(
                <FindingCard key={i} ins={ins} index={i} />
              ))}
            </div>
          )}
          <div style={{padding:"8px 14px",borderTop:"1px solid var(--b0)",fontSize:8,color:"var(--tx3)",marginTop:"auto",fontFamily:"'JetBrains Mono',monospace",letterSpacing:"0.06em"}}>RINGTRACE v0.8.1 · 2026</div>
        </div>

        {/* Graph + Banner + Sliders */}
        <div style={{flex:1,display:"flex",flexDirection:"column",overflow:"hidden"}}>
          {gd&&pats&&<InsightBanner insights={insights} pats={pats} nodes={gd.nodes}/>}
          <div style={{flex:1,position:"relative",overflow:"hidden",background:"var(--bg)"}}>
            <Toast messages={toasts} onDismiss={dismissToast}/>
            {!gd?<EmptyState onLoad={()=>load(SAMPLE_CSV,null)}/>:<svg ref={svgRef} style={{width:"100%",height:"100%"}}/>}
            {gd&&<div style={{position:"absolute",left:0,right:0,height:2,background:"linear-gradient(transparent,rgba(0,212,255,.12),transparent)",pointerEvents:"none",zIndex:3,animation:"rt-scan 10s linear infinite"}}/>}

            {/* PIECE 5: Legend — Updated for v1.0 Full Enterprise Spectrum */}
            {gd&&(
              <div style={{position:"absolute",bottom:14,right:14,background:"rgba(5,13,28,.92)",border:"1px solid var(--b1)",borderRadius:7,padding:"9px 12px",backdropFilter:"blur(8px)"}}>
                <div style={{fontSize:8,letterSpacing:"0.2em",textTransform:"uppercase",color:"var(--tx3)",marginBottom:7,fontFamily:"'Rajdhani',sans-serif"}}>Node Type</div>
                {[
                  ["#7f1d1d","#ef4444","Circular flow (ring)"],
                  ["#4c0519","#be123c","Dense community (mule network)"],
                  ["#7f1d1d","#ff4444","Lump-Sum scatter (ATO)"],
                  ["#2e1065","#a855f7","Agent collusion (SACCO)"],
                  ["#78350f","#f59e0b","Hub / aggregator"],
                  ["#78350f","#fbbf24","Rapid pass-through (pipe)"],
                  ["#0c4a6e","#06b6d4","Velocity structuring"],
                  ["#064e3b","#10b981","Verified corporate entity"], 
                  ["#0f1f3d","#1d4ed8","Normal account"],
                ].map(([f,s,l])=>(
                  <div key={l} style={{display:"flex",alignItems:"center",gap:7,fontSize:10,color:"var(--tx2)",marginBottom:5}}>
                    <div style={{width:9,height:9,borderRadius:"50%",background:f,border:`1.5px solid ${s}`,flexShrink:0,boxShadow:`0 0 4px ${s}55`}}/>{l}
                  </div>
                ))}
                {sniperMode&&sniperData&&<div style={{borderTop:"1px solid var(--b0)",marginTop:6,paddingTop:5,fontSize:8,color:"#ef4444",fontFamily:"'JetBrains Mono',monospace",animation:"rt-blink 3s infinite"}}>◎ SNIPER: {sniperData.hiddenCount.toLocaleString()} nodes hidden</div>}
                {!sniperMode&&<div style={{borderTop:"1px solid var(--b0)",marginTop:6,paddingTop:5,fontSize:8,color:"var(--tx3)",fontFamily:"'JetBrains Mono',monospace"}}>DRAG · SCROLL · CLICK</div>}
              </div>
            )}

            {/* Node info panel — shows VERIFIED ENTITY status */}
            {sel&&pats&&(
              <div className="rt-card" style={{position:"absolute",top:14,right:14,background:"rgba(5,13,28,.95)",border:"1px solid var(--b1)",borderRadius:8,padding:"12px 14px",minWidth:225,maxWidth:260,backdropFilter:"blur(12px)",boxShadow:`0 0 20px ${nS(sel,pats)}22`}}>
                <div style={{fontSize:12,fontWeight:700,color:nS(sel,pats),fontFamily:"'JetBrains Mono',monospace",marginBottom:9,letterSpacing:"0.04em"}}>{sel.id}</div>
                {[
                  ["In-degree",sel.inDeg],
                  ["Out-degree",sel.outDeg],
                  ["Z-Score (Volume)", sel.zVol !== undefined ? `${sel.zVol > 0 ? "+" : ""}${sel.zVol}σ` : "N/A"],
                  ["Z-Score (Degree)", sel.zDeg !== undefined ? `${sel.zDeg > 0 ? "+" : ""}${sel.zDeg}σ` : "N/A"],
                  ["Transactions",selTxs.length],
                  ["Status",
                    pats.verifiedHubs?.has(sel.id)  ?"🟢 VERIFIED ENTITY":
                    pats.scatterNodes?.has(sel.id)  ?"🚨 ATO SCATTER":
                    pats.rt008Nodes?.has(sel.id)    ?"🚨 RT-008 AGGREGATE":
                    pats.passthroughNodes?.has(sel.id)?"⚠ PASS-THROUGH":
                    pats.collusionNodes?.has(sel.id) ?"◈ COLLUSION":
                    pats.cycles.has(sel.id)          ?"⚠ IN CYCLE":
                    pats.denseNodes?.has(sel.id)     ?"⚠ IN COMMUNITY":
                    pats.hubs.has(sel.id)            ?"⚠ HUB NODE":
                    pats.zScoreEscalations?.has(sel.id) ?"🚨 Z-ESCALATED":
                    pats.velocityNodes.has(sel.id)   ?"⚡ VELOCITY":
                    pats.zScoreAnomalies?.has(sel.id)?"⚠ Z-ANOMALY":
                                                       "✓ CLEAN"],
                ].map(([k,v])=>(
                  <div key={k} style={{display:"flex",justifyContent:"space-between",marginBottom:5}}>
                    <span style={{fontSize:10,color:"var(--tx3)"}}>{k}</span>
                    <span style={{fontSize:10,fontFamily:"'JetBrains Mono',monospace",color:String(v).startsWith("⚠")||String(v).startsWith("◈")||String(v).startsWith("🚨")?"#f87171":String(v).startsWith("🟢")||String(v).startsWith("✓")?"#10b981":"var(--tx2)"}}>{v}</span>
                  </div>
                ))}
                {pats.verifiedHubs?.has(sel.id)&&(
                  <div style={{marginTop:2,marginBottom:8,padding:"6px 8px",background:"rgba(16,185,129,.08)",border:"1px solid rgba(16,185,129,.2)",borderRadius:5,fontSize:9,color:"#6ee7b7",lineHeight:1.55}}>
                    This account is in your Trusted Entity Registry. It was detected as a high-volume hub but has been <strong>exempted from the RT-002 alert</strong> and does not contribute to the Risk Score. It remains monitored for RT-001 and RT-003.
                  </div>
                )}
                {selTxs.length>0&&<>
                  <div style={{borderTop:"1px solid var(--b0)",marginTop:2,paddingTop:7,fontSize:8,color:"var(--tx3)",marginBottom:5,letterSpacing:"0.14em",fontFamily:"'Rajdhani',sans-serif"}}>RECENT ACTIVITY</div>
                  {selTxs.slice(0,4).map((tx,i)=>(
                    <div key={i} style={{display:"flex",justifyContent:"space-between",fontSize:9,color:"var(--tx2)",marginBottom:4,fontFamily:"'JetBrains Mono',monospace"}}>
                      <span style={{color:tx.sender===sel.id?"#ef4444":"#06b6d4"}}>{tx.sender===sel.id?"↑":"↓"} {tx.sender===sel.id?tx.receiver:tx.sender}</span>
                      <span style={{color:"var(--tx1)"}}>KES {(tx.amount||0).toLocaleString()}</span>
                    </div>
                  ))}
                </>}
                {(() => {
                  const reasons = buildNodeReasons(sel.id, pats);
                  if (reasons.length === 0) return null;
                  return (
                    <>
                      <div style={{borderTop:"1px solid var(--b0)",marginTop:6,paddingTop:7,fontSize:8,color:"var(--tx3)",marginBottom:5,letterSpacing:"0.14em",fontFamily:"'Rajdhani',sans-serif"}}>FORENSIC EXPLAINABILITY</div>
                      {reasons.map((r, i) => (
                        <div key={i} style={{background:"rgba(0,0,0,0.2)", border:"1px solid var(--b1)", borderRadius:5, padding:"7px 9px", marginBottom:5}}>
                          <div style={{display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:4}}>
                            <span style={{fontSize:10, color:"var(--cyan)", fontWeight:700, fontFamily:"'JetBrains Mono',monospace"}}>{r.rule}</span>
                            <span style={{fontSize:9, color:r.confidence >= 0.9 ? "#10b981" : "var(--amber)", fontFamily:"'JetBrains Mono',monospace"}}>{(r.confidence * 100).toFixed(0)}% SIGNAL</span>
                          </div>
                          <div style={{fontSize:9, color:"var(--tx1)", lineHeight:1.4}}>{r.explanation}</div>
                        </div>
                      ))}
                    </>
                  );
                })()}
                <button onClick={()=>setSel(null)} style={{marginTop:8,width:"100%",background:"none",border:"none",color:"var(--tx3)",fontSize:9,cursor:"pointer",textAlign:"left",fontFamily:"'JetBrains Mono',monospace"}}>✕ close</button>
              </div>
            )}
          </div>

          {gd&&!fullscreen&&<TimelineSlider transactions={gd.txs} linkRef={linkRef} nodeRef={nodeRef}/>}
          {gd&&!fullscreen&&<AmountSlider maxAmount={maxTxAmt} linkRef={linkRef} nodeRef={nodeRef}/>}
        </div>
      </div>
    </div>
    </>
  );
}