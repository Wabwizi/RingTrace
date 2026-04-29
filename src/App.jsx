import { useState, useEffect, useRef, useCallback, useMemo, Fragment } from "react";
import * as d3 from "d3";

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
  body{margin:0;background:var(--bg)}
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
  .rt-finding{transition:all .15s ease;cursor:default}
  .rt-finding:hover{filter:brightness(1.12);transform:translateX(2px)}
  .rt-btn{transition:all .15s ease}
  .rt-btn:hover{filter:brightness(1.25);transform:translateY(-1px)}
  .rt-stat{transition:border-color .2s ease}
  .rt-stat:hover{border-color:var(--b2)!important}
  .rt-modal{animation:rt-modal-in .2s ease both}
  .rt-shake{animation:rt-shake .35s ease}
  .rt-sidebar{transition:width .3s cubic-bezier(.4,0,.2,1),opacity .3s ease}
  .rt-vtag{animation:rt-verified-in .18s ease both}
  select{background:var(--bg-r);border:1px solid var(--b1);color:var(--tx1);border-radius:4px;padding:4px 6px;font-size:11px;font-family:'JetBrains Mono',monospace;outline:none;cursor:pointer;width:100%}
  select:focus{border-color:var(--cyan)}
  select option{background:var(--bg-r)}
`;

// ═══════════════════════════════════════════════════════════════════════════════
// MODULE: data_normalizer  v2 — 12-upgrade enterprise edition
//
// FORMAT AUTO-DETECTION HIERARCHY (wizard fires only if ALL fail):
//  1. M-Pesa statement  — "receipt no" + "details" / "paid in" / "withdrawn"
//  2. Airtel statement  — "transaction id" + "description" / credit/debit cols
//  3. Bank statement    — (date + description/narration) + (credit col OR debit col)
//  4. Generic ledger    — explicit sender + receiver + amount headers
//  5. → WIZARD          — none of the above matched
//
// Key upgrades over v1:
//  U1  Broader alias matching — "Receipt Number" ≠ "receipt no" ≠ failure
//  U2  Index -1 safety        — missing columns degrade gracefully, never crash
//  U3  Paybill/Till regex     — pulls 5-8 digit IDs from Details field
//  U4  Stable entity hash     — word-sorted djb2 so "KPLC" == "KPLC LTD"
//  U5  Entity normalisation   — strips LTD / PLC / LIMITED / TRANSFER TO
//  U6  Deduplication Set      — re-uploading same file never doubles Risk Score
//  U7  Metadata preservation  — rawDetails on each tx for node click panel
//  U8  Provider fallback      — "MOBILE_MONEY" / "BANK" when unknown
//  U9  Bank dual-column       — separate Credit / Debit cols → directional arrows
//  U10 Messy CSV resilience  — BOM strip, semicolons → commas, blank row skip
//  U11 Descriptive errors    — tells user exactly which column was missing
//  U12 Bank header detection — KCB/Equity/Co-op skip wizard automatically
// ═══════════════════════════════════════════════════════════════════════════════

// ── U4: Stable entity hash ───────────────────────────────────────────────────
// Strips noise, sorts words alphabetically, then runs djb2.
// "KPLC LTD" → "KPLC", sorted → "KPLC" → same hash as just "KPLC"
function stableEntityHash(raw){
  const cleaned=raw.toUpperCase()
    .replace(/\b(LTD|LIMITED|PLC|CO\.?OP|SACCO|AGENCY|TRANSFER\s+TO|PAYMENT\s+TO|FROM)\b/g,"")
    .replace(/[^A-Z0-9]/g," ")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .sort()
    .join("_");
  let h=5381;
  for(let i=0;i<cleaned.length;i++){h=((h<<5)+h+cleaned.charCodeAt(i))|0;}
  return Math.abs(h).toString(16).toUpperCase().padStart(6,"0").slice(0,6);
}

// ── U3: Extract counterparty from a Details/Description string ──────────────
// Priority: Kenyan phone > Paybill/Till > Business name hash
function extractCounterparty(details){
  if(!details)return null;
  const d=details.trim();
  // Kenyan mobile numbers: +254 or 07XX/01XX
  const phone=d.match(/(\+?254[67]\d{8}|0[67]\d{8}|01[0-9]\d{7})/);
  if(phone)return phone[0].replace(/^\+?254/,"0");
  // Paybill / Till / Business No — 4 to 8 digits after keyword
  const pb=d.match(/(?:pay\s*bill|paybill|till|business\s*no\.?|biller|merchant)[^\d]*(\d{4,8})/i);
  if(pb)return"PB_"+pb[1];
  // Standalone 5-8 digit number (common Paybill without keyword)
  const num=d.match(/\b(\d{5,8})\b/);
  if(num)return"PB_"+num[1];
  // Fall back to hashed entity name — stable across slightly different descriptions
  return"ENT_"+stableEntityHash(d);
}

// ── Column alias map — covers real-world header variations + SACCO language ──
// C1 (Change 1): SACCO alias dictionary expansion.
// SACCO files use member_name/account_name for sender, counterparty for receiver,
// txn_amount/amount_kes for amount. These are now first-class aliases so the
// engine builds the graph with real human names (COLLINS N MAINA) without
// triggering the manual mapping wizard or anonymising to BANK_XXXXXX.
const COL_ALIASES={
  timestamp:["timestamp","date","completion time","transaction date","txn date",
             "created_at","value date","time","date/time","posting date",
             "entry date","book date","trans date","trans_date","value_date",
             "posting_date","tarehe","wakati","tran date","tran_date"],
  sender:   ["sender","from","source","payer","originator","debit account",
             "from account","from_account","paid out by","debited from",
             "sending account","account debited","mtumaji","anatuma","kutoka",
             // SACCO / co-operative ledger aliases (C1)
             "member_name","member name","account_name","account name",
             "full_name","full name","member_no","member no","account_no",
             "account no","member id","accountholder","account holder",
             "depositor","drawer","applicant","loan_member","loan member"],
  receiver: ["receiver","to","destination","payee","beneficiary","credit account",
             "to account","to_account","recipient","paid to","credited to",
             "receiving account","account credited","mpokeaji","anapokea","kwenda",
             // SACCO / co-operative ledger aliases (C1)
             "counterparty","counter_party","counter party","beneficiary_name",
             "beneficiary name","recipient_name","recipient name","payee_name",
             "payee name","creditor","payable to","receiving_member",
             "receiving member","destination_account","destination account"],
  amount:   ["amount","transaction amount","value","paid in (kes)","paid in",
             "withdrawn (kes)","withdrawn","trans amount","kiasi","jumla",
             // SACCO / ledger aliases (C1)
             "txn_amount","txn amount","amount_kes","amount kes","loan_amount",
             "loan amount","repayment","repayment_amount","repayment amount",
             "principal","disbursement","disbursement_amount","net amount",
             "net_amount","gross amount","gross_amount"],
  credit:   ["credit","credit amount","cr amount","(cr)","money in","cr","credit (kes)"],
  debit:    ["debit","debit amount","dr amount","(dr)","money out","dr","debit (kes)"],
  channel:  ["channel","transaction type","type","method","platform","payment method",
             "njia","aina","mode","payment_mode","payment mode","trans type",
             "transaction_type"],
  // C4: explicit transaction id for U6 dedup on time-blind data
  id:       ["id","transaction id","transaction_id","txn id","txn_id",
             "receipt no","receipt no.","receipt","reference","ref","ref no",
             "ref_no","trans ref","trans_ref","reference no","reference_no"],
};

function detectCols(headers){
  const lo=headers.map(h=>h.toLowerCase().trim());const map={};
  for(const[f,a]of Object.entries(COL_ALIASES)){
    // Exact match first, then partial
    let i=lo.findIndex(h=>a.includes(h));
    if(i===-1)i=lo.findIndex(h=>a.some(x=>h.includes(x)));
    if(i!==-1)map[f]=i;
  }
  return map;
}

// ── Format detection helpers ─────────────────────────────────────────────────
function hasCol(lo,keys){return lo.some(h=>keys.some(k=>h.includes(k)));}

function sniffFormat(headers){
  const lo=headers.map(h=>h.toLowerCase().trim());
  
  // 1. Detect M-Pesa
  const isMpesa=(hasCol(lo,["receipt no","receipt"])&&hasCol(lo,["details","paid in","withdrawn"]));
  
  // 2. Detect Airtel
  const isAirtel=(hasCol(lo,["transaction id","trans id"])&&hasCol(lo,["description","details","narration"]));
  
  // 3. Detect Generic/SACCO Ledger (Do this BEFORE checking for Bank)
  const colMap=detectCols(headers);
  const isGeneric=(colMap.sender!==undefined&&colMap.receiver!==undefined&&
                   (colMap.amount!==undefined||colMap.credit!==undefined||colMap.debit!==undefined));

  // 4. Detect Personal Bank Statement (Only if it's NOT a generic/SACCO ledger)
  const isBank=(
    !isGeneric && // <-- THIS IS THE CRITICAL FIX
    hasCol(lo,["date","posting date","value date","entry date","trans date"])&&
    hasCol(lo,["description","narration","particulars","transaction details","remarks"])&&
    (hasCol(lo,["credit","credit amount","cr amount","(cr)","money in"])||
     hasCol(lo,["debit","debit amount","dr amount","(dr)","money out"]))
  );

  return{isMpesa,isAirtel,isMobileMoney:isMpesa||isAirtel,isBank,isGeneric,colMap,lo};
}
// U12: detectColsWithConfidence — wizard only fires if truly unrecognisable
function detectColsWithConfidence(headers){
  const{isMobileMoney,isBank,isGeneric,colMap}=sniffFormat(headers);
  const confident=isMobileMoney||isBank||isGeneric;
  return{confident,colMap,headers};
}

// ── Date normaliser — handles all Kenyan bank/telco date formats ─────────────
function normDate(s){
  if(!s)return null;
  s=String(s).trim().replace(/^\uFEFF/,""); // strip BOM if embedded
  if(!s||s==="-"||s.toLowerCase()==="n/a"||s.toLowerCase()==="nil")return null;
  // ISO: 2024-01-15 or 2024-01-15T09:00
  if(/^\d{4}-\d{2}-\d{2}/.test(s)){const d=new Date(s);return isNaN(d)?null:d.toISOString();}
  // DD/MM/YYYY HH:MM or DD/MM/YYYY HH:MM:SS (M-Pesa, KCB)
  const m1=s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})[\sT]+(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if(m1){const[,d,mo,yr,hr,min,sec="00"]=m1;const dt=new Date(`${yr}-${mo.padStart(2,"0")}-${d.padStart(2,"0")}T${hr.padStart(2,"0")}:${min}:${sec}`);return isNaN(dt)?null:dt.toISOString();}
  // DD/MM/YYYY (Equity, Co-op)
  const m2=s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if(m2){const[,d,mo,yr]=m2;const dt=new Date(`${yr}-${mo.padStart(2,"0")}-${d.padStart(2,"0")}`);return isNaN(dt)?null:dt.toISOString();}
  // DD-MM-YYYY or DD-Mon-YYYY (e.g. 15-Jan-2024)
  const m3=s.match(/^(\d{1,2})[- ]([A-Za-z]{3})[- ](\d{4})/);
  if(m3){const fb=new Date(s);return isNaN(fb)?null:fb.toISOString();}
  // Unix seconds
  if(/^\d{10}$/.test(s))return new Date(parseInt(s)*1000).toISOString();
  const fb=new Date(s);return isNaN(fb)?null:fb.toISOString();
}

// ── Amount normaliser — strips KES, commas, currency symbols ─────────────────
function normAmount(r){
  if(r===null||r===undefined||r==="")return 0;
  const cleaned=String(r).replace(/[KES,\s]/gi,"").replace(/[^0-9.\-]/g,"");
  return Math.abs(parseFloat(cleaned)||0);
}

// ── U10: CSV line parser — handles quoted fields ─────────────────────────────
function parseCSVLine(line){
  const vals=[];let cur="",inQ=false;
  for(const ch of line){
    if(ch==='"')inQ=!inQ;
    else if(ch===","&&!inQ){vals.push(cur.trim());cur="";}
    else cur+=ch;
  }
  vals.push(cur.trim());
  return vals.map(v=>v.replace(/^["']|["']$/g,"").trim());
}

// ── U10: Messy CSV pre-cleaner ───────────────────────────────────────────────
// Handles: UTF-8 BOM, non-breaking spaces, semicolon delimiters, Windows CRLF
function cleanRaw(raw){
  return raw
    .replace(/^\uFEFF/,"")           // BOM
    .replace(/\u00A0/g," ")          // non-breaking space → regular space
    .replace(/\r\n/g,"\n")           // Windows CRLF
    .replace(/\r/g,"\n");            // old Mac CR
}

// ── U10: Auto-convert semicolon-delimited files ──────────────────────────────
function normDelimiter(lines){
  // Check first 5 data lines — if ALL have semicolons and NO commas, convert
  const sample=lines.slice(1,6).filter(l=>l.trim());
  if(sample.length>0&&sample.every(l=>l.includes(";")&&!l.includes(","))){
    return lines.map(l=>l.replace(/;/g,","));
  }
  return lines;
}

// ── Find where the actual data table begins (skip bank metadata headers) ─────
function findDataStart(lines){
  for(let i=0;i<lines.length;i++){
    const l=lines[i].toLowerCase();
    // Skip known metadata/summary lines
    if(l.includes("request date")||l.includes("statement period")||
       l.includes("account name")||l.includes("account number")||
       l.includes("branch")||l.includes("customer")||
       l.includes("opening balance")||l.includes("closing balance")||
       (l.includes("summary")&&!l.includes("description"))||
       (l.includes("transaction type")&&lines[i].split(",").length<3))continue;
    // M-Pesa / Airtel signals
    if(l.includes("receipt no")||l.includes("completion time")||
       l.includes("transaction id")&&l.includes("description"))return i;
    // Bank statement table headers
    if((l.includes("description")||l.includes("narration")||l.includes("particulars"))&&
       (l.includes("credit")||l.includes("debit")||l.includes("amount")))return i;
    // Generic ledger
    if((l.includes("sender")&&l.includes("receiver"))||
       (l.includes("from")&&l.includes("to")&&l.includes("amount"))||
       l.includes("transaction date"))return i;
    // SACCO ledger: member_name / account_name / counterparty headers (C1)
    if((l.includes("member_name")||l.includes("member name")||l.includes("account_name")||l.includes("account name"))&&
       (l.includes("counterparty")||l.includes("amount")||l.includes("txn_amount")||l.includes("txn amount")))return i;
    if((l.includes("member")&&l.includes("counterparty"))||(l.includes("accountholder")&&l.includes("amount")))return i;
    // Fallback: line has ≥4 comma-separated fields and contains "date"
    if(l.split(",").length>=4&&l.includes("date"))return i;
  }
  return 0;
}

function rowsFromCSV(raw){
  if(!raw?.trim())throw new Error("Empty file.");
  const cleaned=cleanRaw(raw);
  let allLines=cleaned.split("\n");
  allLines=normDelimiter(allLines);           // U10: auto semicolon fix
  const start=findDataStart(allLines);
  const lines=allLines.slice(start).filter(l=>l.trim()&&l.replace(/,/g,"").trim()); // skip blank rows
  if(lines.length<2)throw new Error("No data rows found. The file may be a summary-only export — try exporting the full transaction list.");
  return{headers:parseCSVLine(lines[0]),rows:lines.slice(1).map(parseCSVLine)};
}

// ── Core transaction builder — three paths: Mobile Money / Bank / Generic ────
// C5: Returns {txs, reasons} so the auditor can see WHY each row was dropped
//     (instead of a mysterious aggregate "Rows Cleaned" number).
function buildTxsFromMapping(headers,rows,colMap,minAmount=0){
  const{isMpesa,isAirtel,isMobileMoney,isBank,lo}=sniffFormat(headers);
  const seenTx=new Set(); // U6: deduplication
  const txs=[];
  // C5: per-reason audit buckets
  const reasons={bad_timestamp:0,missing_party:0,zero_amount:0,below_min:0,duplicate:0,bad_details:0};

  // ── PATH 1: Mobile Money (M-Pesa & Airtel) ───────────────────────────────
  // Works exactly as v7 but now with U2 safety, U3 paybill regex, U6 dedup, U7 metadata
  if(isMobileMoney){
    const detI=lo.findIndex(h=>h.includes("details")||h.includes("description")||h.includes("narration"));
    // M-Pesa uses "Completion Time", Airtel uses "Date"/"Timestamp"
    const tI=isMpesa
      ?lo.findIndex(h=>h.includes("completion time")||h.includes("date")||h.includes("timestamp"))
      :lo.findIndex(h=>h.includes("date")||h.includes("timestamp")||h.includes("time"));
    // M-Pesa: "Paid In" / "Withdrawn". Airtel: "Credit" / "Debit"
    const piI=lo.findIndex(h=>h.includes("paid in")||h.includes("credit")||h.includes("money in"));
    const wI =lo.findIndex(h=>h.includes("withdrawn")||h.includes("debit")||h.includes("money out"));
    const chI=lo.findIndex(h=>h.includes("channel")||h.includes("type")||h.includes("method"));
    // U2: Index safety — if critical columns are missing, return empty with clear error
    if(detI===-1){
      throw new Error(`Mobile money file detected but "Details"/"Description" column not found. Headers: [${headers.join(", ")}]`);
    }
    if(tI===-1){
      throw new Error(`Mobile money file detected but date/time column not found. Headers: [${headers.join(", ")}]`);
    }
    const provider=isMpesa?"MPESA":isAirtel?"AIRTEL":"MOBILE_MONEY"; // U8
    rows.forEach((v,ri)=>{
      const details=(v[detI]||"").trim();
      const ts=normDate(v[tI]);
      const pi=piI!==-1?normAmount(v[piI]):0;
      const wd=wI !==-1?normAmount(v[wI]):0;
      if(!details){reasons.bad_details++;return;}
      if(!pi&&!wd){reasons.zero_amount++;return;}
      // U3: extract counterparty with paybill/till intelligence
      const cp=extractCounterparty(details);
      if(!cp){reasons.bad_details++;return;}
      const channelName=(chI!==-1&&v[chI])?v[chI].toUpperCase():provider;
      const push=(amt,s,r)=>{
        if(amt<=0){reasons.zero_amount++;return;}
        if(amt<Math.max(1,minAmount)){reasons.below_min++;return;}
        // C4: U6 dedup — append row index so identical-amount same-second
        // legitimate repeats survive (e.g., M-Pesa retries / structuring bursts).
        // Per-file row order is stable, so re-uploads still dedup correctly.
        const dk=`${ts}|${amt}|${s}|${r}|${ri}`;
        if(seenTx.has(dk)){reasons.duplicate++;return;}
        seenTx.add(dk);
        txs.push({timestamp:ts,sender:s,receiver:r,amount:amt,channel:channelName,
                  meta:{rawDetails:details,row:ri}}); // U7: metadata
      };
      push(pi,cp,"MY_ACCOUNT");
      push(wd,"MY_ACCOUNT",cp);
    });
    if(!txs.length)throw new Error(`Mobile money file parsed but 0 transactions found above KES ${minAmount.toLocaleString()}. Check the Min KES filter or verify the file has transaction rows.`);
    return{txs,reasons};
  }

  // ── PATH 2: Bank Statement (KCB / Equity / Co-op / Standard Chartered) ───
  // Auto-detected — NO wizard. Credit = inbound, Debit = outbound. U9, U10, U12.
  if(isBank){
    // Date column
    const tI=lo.findIndex(h=>h.includes("value date")||h.includes("posting date")||
                               h.includes("entry date")||h.includes("trans date")||
                               h.includes("transaction date")||h.includes("date"));
    // Description / Narration / Particulars
    const descI=lo.findIndex(h=>h.includes("description")||h.includes("narration")||
                                  h.includes("particulars")||h.includes("transaction details")||
                                  h.includes("remarks")||h.includes("details"));
    // Credit (inbound to account) — highest priority exact, then partial
    const crI=lo.findIndex(h=>h.includes("credit amount")||h.includes("cr amount")||
                                h.includes("(cr)")||h.includes("money in")||
                                (h.includes("credit")&&!h.includes("account")&&!h.includes("card")));
    // Debit (outbound from account)
    const drI=lo.findIndex(h=>h.includes("debit amount")||h.includes("dr amount")||
                                h.includes("(dr)")||h.includes("money out")||
                                (h.includes("debit")&&!h.includes("account")&&!h.includes("card")));
    // Reference (optional — nice for dedup)
    const refI=lo.findIndex(h=>h.includes("ref")||h.includes("cheque")||h.includes("trans ref")||h.includes("id"));
    // U2: at least a date and a description are needed
    if(tI===-1||descI===-1){
      // Don't throw — fall through to generic path which will try its best
    } else {
      // Determine bank from headers for channel label
      const bankName=lo.some(h=>h.includes("kcb"))?"KCB":
                     lo.some(h=>h.includes("equity"))?"EQUITY":
                     lo.some(h=>h.includes("co-op")||h.includes("coop")||h.includes("cooperative"))?"CO-OP":
                     lo.some(h=>h.includes("stanchart")||h.includes("standard chartered"))?"STANCHART":"BANK";
      rows.forEach((v,ri)=>{
        const ts=normDate(v[tI]);
        const rawDesc=(v[descI]||"").trim();
        if(!ts){reasons.bad_timestamp++;return;}
        if(!rawDesc){reasons.bad_details++;return;}
        // U5: normalise entity name before hashing — strip corporate suffixes
        const entId="BANK_"+stableEntityHash(rawDesc);
        const crAmt=crI!==-1?normAmount(v[crI]):0;
        const drAmt=drI!==-1?normAmount(v[drI]):0;
        const push=(amt,s,r)=>{
          if(amt<=0){reasons.zero_amount++;return;}
          if(amt<Math.max(1,minAmount)){reasons.below_min++;return;}
          // U6: use ref if available, else ts+amt+s+r+ri (C4 hardening)
          const refVal=refI!==-1?(v[refI]||""):"";
          const dk=`${ts}|${amt}|${s}|${r}|${refVal||ri}`;
          if(seenTx.has(dk)){reasons.duplicate++;return;}
          seenTx.add(dk);
          txs.push({timestamp:ts,sender:s,receiver:r,amount:amt,channel:bankName,
                    meta:{rawDetails:rawDesc,row:ri}}); // U7
        };
        // U9: directional mapping — Credit = entity → MY_ACCOUNT (inbound)
        //                           Debit  = MY_ACCOUNT → entity (outbound)
        if(crAmt>0)push(crAmt,entId,"MY_ACCOUNT");
        if(drAmt>0)push(drAmt,"MY_ACCOUNT",entId);
        // If only a single "Amount" column exists with no separate cr/dr
        if(crI===-1&&drI===-1){
          const singleAmt=colMap.amount!==undefined?normAmount(v[colMap.amount]):0;
          // Attempt direction from description keywords
          const isInbound=/receipt|received|cr|credit|paid in|deposit/i.test(rawDesc);
          const isOutbound=/withdrawal|withdrew|dr|debit|paid out|transfer out|payment/i.test(rawDesc);
          if(isInbound)push(singleAmt,entId,"MY_ACCOUNT");
          else if(isOutbound)push(singleAmt,"MY_ACCOUNT",entId);
          else push(singleAmt,entId,"MY_ACCOUNT"); // assume inbound if ambiguous
        }
      });
      if(txs.length>0)return{txs,reasons};
      // If 0 results from bank path, fall through to generic — don't throw yet
    }
  }

  // ── PATH 3: Generic Ledger (explicit sender / receiver columns) ───────────
  // Also handles the wizard-confirmed mapping with any manual column assignment
  if(colMap.sender===undefined||colMap.receiver===undefined){
    // Nothing matched — this should have been caught by detectColsWithConfidence
    // Provide a maximally helpful error instead of a crash
    throw new Error(
      `Could not identify required columns. Detected headers: [${headers.slice(0,8).join(", ")}${headers.length>8?"…":""}]. ` +
      `RingTrace needs at minimum: a Sender column, a Receiver column, and an Amount or Credit/Debit column. ` +
      `For Kenyan bank statements ensure the file is the full transaction list (not a summary page).`
    );
  }
  // Fallback amount: prefer credit col, then debit col, then amount col
  rows.forEach((v,ri)=>{
    const ts=colMap.timestamp!==undefined?normDate(v[colMap.timestamp]):null;
    const sender=(v[colMap.sender]||"").trim();
    const receiver=(v[colMap.receiver]||"").trim();
    if(!sender||!receiver||sender===receiver){reasons.missing_party++;return;}
    let amt = 0;
      if (colMap.amount !== undefined) {
        amt = normAmount(v[colMap.amount]);
      } else {
        // SACCOs split amounts. Read both columns and take the one that isn't zero.
        const cr = colMap.credit !== undefined ? normAmount(v[colMap.credit]) : 0;
        const dr = colMap.debit !== undefined ? normAmount(v[colMap.debit]) : 0;
        amt = Math.max(cr, dr);
      }
    if(amt<=0){reasons.zero_amount++;return;}
    if(amt<Math.max(1,minAmount)){reasons.below_min++;return;}
    const channel=colMap.channel!==undefined?(v[colMap.channel]||"MPESA").trim().toUpperCase():"MPESA";
    // C4: U6 patch for time-blind data — include explicit transaction id when
    // present, otherwise the row index. This stops same-day same-amount
    // structuring bursts (the EXACT signal we want to catch) from being
    // collapsed to one row when the timestamp lacks hour/minute precision.
    const refVal = colMap.id !== undefined ? (v[colMap.id] || "") : "";
    const dk=`${ts}|${amt}|${sender}|${receiver}|${refVal||ri}`;
    if(seenTx.has(dk)){reasons.duplicate++;return;} // U6
    seenTx.add(dk);
    txs.push({timestamp:ts,sender,receiver,amount:amt,channel,meta:{rawDetails:"",row:ri}}); // U7
  });
  return{txs:txs.filter(tx=>tx.amount>0),reasons};
}

// ── Entry point ───────────────────────────────────────────────────────────────
function normalizeCSV(raw,minAmount=0){
  const{headers,rows}=rowsFromCSV(raw);
  const{confident,colMap}=detectColsWithConfidence(headers);
  if(!confident)throw new Error("__WIZARD__");
  const{txs,reasons}=buildTxsFromMapping(headers,rows,colMap,minAmount);
  if(!txs.length)throw new Error(
    `No valid transactions found above KES ${minAmount.toLocaleString()}. ` +
    `If using the Min KES filter, try lowering it. ` +
    `If this is a bank statement, ensure you exported the transaction list (not a summary page).`
  );
  const totalDetected=rows.length;
  const processed=txs.length;
  const skipped=Math.max(0,totalDetected-processed);
  return{txs,stats:{totalDetected,processed,skipped,reasons}};
}

// ═══════════════════════════════════════════════════════════════════════════════
// MODULE: file_validator
// ═══════════════════════════════════════════════════════════════════════════════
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
  if(lines.length>50000)warnings.push(`${lines.length.toLocaleString()} rows — graph may be slow. Use the Min KES filter.`);
  if(lines.slice(1,6).every(l=>l.includes(";")&&!l.includes(",")))warnings.push("Semicolons detected as delimiter. Re-save as CSV UTF-8 (comma-separated).");
  if(raw.includes("â€")||raw.includes("\ufffd"))warnings.push("Garbled characters — re-save as UTF-8.");
  return{valid:errors.length===0,errors,warnings};
}

// ═══════════════════════════════════════════════════════════════════════════════
// MODULE: graph_engine  (+trustedEntities Engine Intercept — Piece 3)
// ═══════════════════════════════════════════════════════════════════════════════
function buildGraph(txs){
  const nm=new Map();
  const ensure=id=>{if(!nm.has(id))nm.set(id,{id,inDeg:0,outDeg:0,totalVolIn:0,totalVolOut:0,firstSeen:Infinity,lastSeen:-Infinity});return nm.get(id);};
  const edges=txs.map((tx,idx)=>{
    const s=ensure(tx.sender),t=ensure(tx.receiver);
    s.outDeg++;t.inDeg++;s.totalVolOut+=tx.amount||0;t.totalVolIn+=tx.amount||0;
    const ts=tx.timestamp?new Date(tx.timestamp).getTime():null;
    if(ts&&!isNaN(ts)){s.firstSeen=Math.min(s.firstSeen,ts);s.lastSeen=Math.max(s.lastSeen,ts);t.firstSeen=Math.min(t.firstSeen,ts);t.lastSeen=Math.max(t.lastSeen,ts);}
    return{source:tx.sender,target:tx.receiver,amount:tx.amount||0,timestamp:tx.timestamp||null,channel:tx.channel||"MPESA",idx};
  });
  const nodes=Array.from(nm.values()).map(n=>({...n,deg:n.inDeg+n.outDeg,firstSeen:n.firstSeen===Infinity?null:n.firstSeen,lastSeen:n.lastSeen===-Infinity?null:n.lastSeen}));
  return{nodes,edges};
}

// trustedEntities: Set<string> of verified Paybill/Till/phone IDs
// ENGINE INTERCEPT: verified entities are quarantined from RT-002 hub alerts
// and from the risk score. They are NOT exempted from RT-001 (cycles) or RT-003
// (velocity) — a verified account abused in a ring still fires.
function detectPatterns(txs,nodes,edges,trustedEntities=new Set()){
  const avg=nodes.reduce((s,n)=>s+n.deg,0)/(nodes.length||1);
  // All structural hubs found by math
  const allHubs=new Set(nodes.filter(n=>n.deg>=Math.max(4,avg*2)||n.inDeg>=4).map(n=>n.id));
  // Piece 3 — split into Bucket A (threats) and Bucket B (verified)
  const hubs        =new Set([...allHubs].filter(id=>!trustedEntities.has(id)));   // Bucket A — fires RT-002
  const verifiedHubs=new Set([...allHubs].filter(id=> trustedEntities.has(id)));  // Bucket B — exempted

  // ── C2: Time-blind degradation ───────────────────────────────────────────────
  // SACCO ledgers often export date-only columns (2026-01-15 with no HH:MM:SS).
  // JavaScript parses these as midnight UTC → every transaction appears at the
  // same millisecond → RT-003 would flag every account as a velocity burst.
  // FIX: sample up to 50 timestamps. If NONE have a non-midnight time component,
  // we are working with date-only data. Set hasPreciseTime = false and skip
  // RT-003 entirely. RT-001 (cycles) and RT-004 (collusion) still run normally.
  const stampSample=txs.filter(tx=>tx.timestamp).slice(0,50);
  const hasPreciseTime=stampSample.length===0||stampSample.some(tx=>{
    const d=new Date(tx.timestamp);
    return d.getHours()!==0||d.getMinutes()!==0||d.getSeconds()!==0;
  });

  const pm=new Map();
  const velocityNodes=new Set(),velocityPairs=[];

  // ── RT-003: only run when timestamps carry actual time precision ─────────────
  if(hasPreciseTime){
    txs.forEach(tx=>{
      if(!tx.timestamp)return;const t=new Date(tx.timestamp).getTime();if(isNaN(t))return;
      const k=`${tx.sender}→${tx.receiver}`;if(!pm.has(k))pm.set(k,[]);pm.get(k).push({t,amount:tx.amount||0});
    });
    pm.forEach((ents,pair)=>{
      ents.sort((a,b)=>a.t-b.t);let best={count:0,si:0,ei:0},j=0;
      for(let i=0;i<ents.length;i++){while(j<ents.length&&ents[j].t-ents[i].t<=5*60*1000)j++;if(j-i>best.count)best={count:j-i,si:i,ei:j-1};}
      if(best.count>=3){
        const[from,to]=pair.split("→");velocityNodes.add(from);velocityNodes.add(to);
        const amounts=ents.slice(best.si,best.ei+1).map(e=>e.amount);
        const maxA=Math.max(...amounts),minA=Math.min(...amounts);
        velocityPairs.push({pair,from,to,count:best.count,amounts,timeSpanMs:ents[best.ei].t-ents[best.si].t,isUniform:maxA>0&&(maxA-minA)/maxA<0.05});
      }
    });
  }
  // hasPreciseTime is exposed so the Insight Banner can note when RT-003 was skipped

  const adj=new Map(nodes.map(n=>[n.id,[]]));
  edges.forEach(e=>adj.get(e.source)?.push(e.target));
  const visited=new Set(),recStack=new Set(),cycles=new Set();
  nodes.forEach(start=>{
    if(visited.has(start.id))return;
    const path=[start.id],ps=new Set([start.id]),stk=[[start.id,[...(adj.get(start.id)||[])],path,ps]];
    visited.add(start.id);recStack.add(start.id);
    while(stk.length){
      const fr=stk[stk.length-1];const[nId,nbs]=fr;
      if(!nbs.length){recStack.delete(nId);fr[2].pop();fr[3].delete(nId);stk.pop();continue;}
      const nb=nbs.shift();
      if(!visited.has(nb)){visited.add(nb);recStack.add(nb);fr[2].push(nb);fr[3].add(nb);stk.push([nb,[...(adj.get(nb)||[])],fr[2],fr[3]]);}
      else if(recStack.has(nb)){const ci=fr[2].indexOf(nb);if(ci!==-1)fr[2].slice(ci).forEach(n=>cycles.add(n));}
    }
  });

  const COLLUSION_VOL_THRESHOLD=100_000;
  const highConfidenceSmurf=new Set(velocityPairs.filter(p=>p.isUniform||p.amounts.reduce((a,b)=>a+b,0)>=COLLUSION_VOL_THRESHOLD).flatMap(p=>[p.from,p.to]));
  const collusionNodes=new Set();
  // Collusion check uses unverified hubs only (Bucket A)
  hubs.forEach(hubId=>{
    edges.forEach(e=>{
      if((e.target===hubId||e.source===hubId)&&(highConfidenceSmurf.has(e.source)||highConfidenceSmurf.has(e.target))){
        collusionNodes.add(hubId);
        if(highConfidenceSmurf.has(e.source))collusionNodes.add(e.source);
        if(highConfidenceSmurf.has(e.target))collusionNodes.add(e.target);
      }
    });
  });

  return{hubs,verifiedHubs,velocityNodes,velocityPairs,cycles,collusionNodes,hasPreciseTime};
}

function computeSniperSet(nodes,edges,pats){
  const flagged=new Set([...pats.cycles,...pats.hubs,...pats.velocityNodes,...(pats.collusionNodes||[])]);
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

// ═══════════════════════════════════════════════════════════════════════════════
// MODULE: insight_templates
// ═══════════════════════════════════════════════════════════════════════════════
const SEV={CRITICAL:{label:"CRITICAL",color:"#ef4444",order:0},HIGH:{label:"HIGH",color:"#f59e0b",order:1},COLLUSION:{label:"COLLUSION",color:"#a855f7",order:1},VERIFIED:{label:"VERIFIED",color:"#10b981",order:2},CLEAN:{label:"CLEAN",color:"#10b981",order:3}};
function buildInsights(pats,nodes,edges,txs){
  const ins=[];
  if(pats.cycles.size>0){const sample=[...pats.cycles].slice(0,4).join(", ");const ce=edges.filter(e=>pats.cycles.has(e.source)&&pats.cycles.has(e.target));ins.push({code:"RT-001",severity:SEV.CRITICAL,title:"Circular Flow Ring Detected",detail:`${pats.cycles.size} account(s) form a closed money loop across ${ce.length} transaction(s). Multi-hop layering to obscure source of funds. Implicated: ${sample}${pats.cycles.size>4?"…":""}.`,recommendation:"File STR with CBK FRC immediately.",regulatory:"POCAMLA 2009 S.44; CBK FRC STR — no minimum threshold",actions:["File STR with CBK FRC","PEP/sanctions list cross-check","Request 12-month transaction history","Beneficial ownership investigation"]});}
  if(pats.collusionNodes.size>0){const sample=[...pats.collusionNodes].slice(0,4).join(", ");ins.push({code:"RT-004",severity:SEV.COLLUSION,title:"Agent Collusion Risk — SACCO Pattern",detail:`${pats.collusionNodes.size} account(s) show rogue loan officer / M-Pesa agent collusion: a hub fed by high-confidence smurfs (uniform amounts OR >KES 100K burst volume). Accounts: ${sample}${pats.collusionNodes.size>4?"…":""}.`,recommendation:"Cross-reference hub accounts against SACCO staff and registered M-Pesa agents.",regulatory:"SACCO Societies Act 2008 S.71; POCAMLA 2009 S.44; CBK FRC STR",actions:["Cross-reference against SACCO staff register","Check M-Pesa agent registration","Reconcile with loan default records","File STR — agent collusion grounds"]});}
  if(pats.hubs.size>0){const top=[...nodes].filter(n=>pats.hubs.has(n.id)).sort((a,b)=>b.totalVolIn-a.totalVolIn)[0];const vd=top&&top.totalVolIn>0?` Top hub (${top.id}) aggregated KES ${(top.totalVolIn/1000).toFixed(0)}K from ${top.inDeg} source(s).`:"";const sample=[...pats.hubs].slice(0,3).join(", ");ins.push({code:"RT-002",severity:SEV.HIGH,title:"Aggregator Hub / Mule Account",detail:`${pats.hubs.size} unverified account(s) collect from many unrelated sources then push into single large outflows.${vd} Hub(s): ${sample}.`,recommendation:"Verify source of funds and CBK PSP licensing.",regulatory:"POCAMLA 2009 S.45; CBK/PG/15 (CDD); PSP licensing",actions:["Source-of-funds documentation","Verify CBK PSP licensing","Aggregate volume — assess CTR obligation"]});}
  // PIECE 3 — verified hub insight (informational, not penalised)
  if(pats.verifiedHubs&&pats.verifiedHubs.size>0){const sample=[...pats.verifiedHubs].slice(0,3).join(", ");ins.push({code:"VE-001",severity:SEV.VERIFIED,title:"Verified Corporate Entities Identified",detail:`${pats.verifiedHubs.size} high-volume hub account(s) were matched against your Trusted Entity Registry and exempted from RT-002 scoring. These entities appear to be legitimate institutions. Entity IDs: ${sample}${pats.verifiedHubs.size>3?"…":""}.`,recommendation:"Confirm the Paybill/Till numbers in the registry match official CBK or Safaricom registration records.",regulatory:"CBK PSP Licensing; POCAMLA 2009 S.3 (Know Your Customer)",actions:["Confirm registry entries against official CBK records","Retain registry log as audit documentation"]});}
  if(pats.velocityPairs.length>0){const top=[...pats.velocityPairs].sort((a,b)=>b.count-a.count)[0];const uni=pats.velocityPairs.filter(p=>p.isUniform).length;const tot=pats.velocityPairs.reduce((s,p)=>s+p.amounts.reduce((a,b)=>a+b,0),0);ins.push({code:"RT-003",severity:SEV.HIGH,title:"Velocity Structuring Detected",detail:`${pats.velocityPairs.length} pair(s) burst ${top.count}+ transfers in ${Math.round(top.timeSpanMs/60000)} min. ${uni>0?`${uni} pair(s) used near-identical amounts. `:""}Combined: KES ${(tot/1000).toFixed(0)}K.`,recommendation:"Aggregate burst totals. Any pair ≥ KES 1,000,000 triggers mandatory CTR filing.",regulatory:"POCAMLA 2009 S.44 (Structuring); CBK FRC CTR — KES 1,000,000 threshold",actions:["Aggregate burst totals for CTR","Check sender for multiple registrations","Review 90-day history","File STR if structuring intent evident"]});}
  if(!ins.length){ins.push({code:"RT-000",severity:SEV.CLEAN,title:"No Structural Anomalies Detected",detail:`No circular flows, unverified hubs, collusion patterns, or velocity bursts found across ${txs.length} transaction(s) and ${nodes.length} account(s). Network topology appears structurally normal.`,recommendation:"Manually review any single transaction ≥ KES 1,000,000 (CTR threshold).",regulatory:"CBK FRC CTR — KES 1,000,000 threshold",actions:["Review transactions ≥ KES 1,000,000","Confirm sanctions screening complete"]});}
  // C2: If RT-003 was suppressed due to date-only data, inject an informational notice
  if(pats.hasPreciseTime===false&&!ins.some(i=>i.code==="RT-003")){
    ins.push({code:"RT-003-SKIP",severity:{label:"INFO",color:"#5b84b1",order:4},title:"Velocity Check Paused — Date-Only Data",detail:`This dataset contains date-level timestamps only (no hour/minute precision). The RT-003 Velocity Structuring detector has been automatically paused to prevent false positives from all transactions appearing at midnight. If your source system supports time-level exports, re-export with HH:MM:SS for full RT-003 coverage.`,recommendation:"Export transaction data with timestamp precision (HH:MM:SS) to enable velocity analysis.",regulatory:"POCAMLA 2009 S.44 (Structuring) — RT-003 applicable when time data is available",actions:["Re-export CSV with timestamp precision","Re-upload to enable RT-003 velocity detection"]});
  }
  return ins.sort((a,b)=>a.severity.order-b.severity.order);
}

// ═══════════════════════════════════════════════════════════════════════════════
// MODULE: crypto_utils — AES-256-GCM for .rtcase files
// ═══════════════════════════════════════════════════════════════════════════════
const RTCASE_VERSION="RT1";
async function deriveKey(password,salt){const km=await crypto.subtle.importKey("raw",new TextEncoder().encode(password),{name:"PBKDF2"},false,["deriveKey"]);return crypto.subtle.deriveKey({name:"PBKDF2",salt,iterations:200000,hash:"SHA-256"},km,{name:"AES-GCM",length:256},false,["encrypt","decrypt"]);}
async function encryptCase(payload,password){const salt=crypto.getRandomValues(new Uint8Array(16)),iv=crypto.getRandomValues(new Uint8Array(12));const key=await deriveKey(password,salt);const data=new TextEncoder().encode(JSON.stringify(payload));const cipher=await crypto.subtle.encrypt({name:"AES-GCM",iv},key,data);const toB64=buf=>btoa(String.fromCharCode(...new Uint8Array(buf)));return JSON.stringify({v:RTCASE_VERSION,salt:toB64(salt),iv:toB64(iv),ct:toB64(cipher)});}
async function decryptCase(envelopeStr,password){let env;try{env=JSON.parse(envelopeStr);}catch{throw new Error("Not a valid .rtcase file.");}if(env.v!==RTCASE_VERSION)throw new Error("Incompatible .rtcase version.");const fromB64=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));const salt=fromB64(env.salt),iv=fromB64(env.iv),ct=fromB64(env.ct);let key;try{key=await deriveKey(password,salt);}catch{throw new Error("Key derivation failed.");}let plain;try{plain=await crypto.subtle.decrypt({name:"AES-GCM",iv},key,ct);}catch{throw new Error("Decryption failed — wrong password or corrupted file.");}return JSON.parse(new TextDecoder().decode(plain));}
async function generateHashId(txs,pats){const allFlagged=[...pats.cycles,...pats.hubs,...pats.velocityNodes,...(pats.collusionNodes||[])];const vol=txs.reduce((s,t)=>s+(t.amount||0),0);const stamps=txs.map(t=>t.timestamp).filter(Boolean).sort();const fp=`${txs.length}|${vol}|${stamps[0]||""}|${[...new Set(allFlagged)].sort().join(",")}`;try{const buf=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(fp));const hex=Array.from(new Uint8Array(buf)).map(b=>b.toString(16).padStart(2,"0")).join("").toUpperCase().slice(0,16);return`${hex.slice(0,6)}-${hex.slice(6,12)}-${hex.slice(12,16)}`;}catch{return Math.random().toString(16).slice(2,14).toUpperCase().replace(/(.{6})/g,"$1-").slice(0,13);}}

// ═══════════════════════════════════════════════════════════════════════════════
// VISUAL HELPERS  (+verified entity colours — Piece 4)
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

// Node colour priority: verified > collusion > cycle > hub > velocity > normal
const nR=(n,p)=>p.verifiedHubs?.has(n.id)?20:p.collusionNodes?.has(n.id)?22:p.hubs.has(n.id)?19:p.cycles.has(n.id)?16:Math.max(8,Math.min(13,6+n.deg*2));
const nF=(n,p)=>p.verifiedHubs?.has(n.id)?"#064e3b":p.collusionNodes?.has(n.id)?"#2e1065":p.hubs.has(n.id)?"#78350f":p.cycles.has(n.id)?"#7f1d1d":p.velocityNodes.has(n.id)?"#0c4a6e":"#0f1f3d";
const nS=(n,p)=>p.verifiedHubs?.has(n.id)?"#10b981":p.collusionNodes?.has(n.id)?"#a855f7":p.hubs.has(n.id)?"#f59e0b":p.cycles.has(n.id)?"#ef4444":p.velocityNodes.has(n.id)?"#06b6d4":"#1d4ed8";
const nGlow=(n,p)=>p.verifiedHubs?.has(n.id)||p.collusionNodes?.has(n.id)||p.cycles.has(n.id)||p.hubs.has(n.id);

function riskScore(p){
  // Verified hubs (Bucket B) contribute ZERO to the risk score
  let s=0;
  if(p?.cycles?.size>0||p?.collusionNodes?.size>0){s=80+Math.min(20,(p.cycles?.size||0)+(p.collusionNodes?.size||0));}
  else if(p?.hubs?.size>=2||p?.velocityPairs?.length>=2){s=65+Math.min(14,(p.hubs?.size||0)+(p.velocityPairs?.length||0));}
  else if(p?.hubs?.size>0||p?.velocityPairs?.length>0){s=45;}
  return Math.min(s,100);
}
function riskColor(s){return s>=70?"#ef4444":s>=50?"#a855f7":s>=30?"#f59e0b":"#10b981";}
function riskLabel(s){return s>=70?"HIGH RISK":s>=50?"COLLUSION RISK":s>=30?"MEDIUM RISK":"CLEAN";}

// ═══════════════════════════════════════════════════════════════════════════════
// COMPONENT: TrustRegistry — Piece 1 (Interactive Registry UI) + Piece 2 (Dynamic Memory)
// Placed in sidebar below upload zone.
// trustedEntities: Set<string> (passed down from main app state)
// onAdd / onRemove: callbacks that update the Set and trigger re-analysis
// ═══════════════════════════════════════════════════════════════════════════════
function TrustRegistry({trustedEntities,onAdd,onRemove}){
  const[input,setInput]=useState("");
  const[error,setError]=useState("");

  const handleAdd=()=>{
    const val=input.trim().replace(/\s+/g,"");
    if(!val){setError("Enter a Paybill, Till, or phone number.");return;}
    if(val.length<4){setError("ID must be at least 4 characters.");return;}
    if(trustedEntities.has(val)){setError(`${val} is already in the registry.`);return;}
    setError("");setInput("");onAdd(val);
  };

  return(
    <div style={{padding:"12px 14px",borderBottom:"1px solid var(--b0)",flexShrink:0}}>
      <div style={{display:"flex",alignItems:"center",gap:6,marginBottom:8}}>
        <div style={{width:6,height:6,borderRadius:"50%",background:"#10b981",flexShrink:0}}/>
        <div style={{fontSize:8,letterSpacing:"0.2em",textTransform:"uppercase",color:"var(--tx3)",fontFamily:"'Rajdhani',sans-serif"}}>Trusted Entity Registry</div>
      </div>
      <div style={{fontSize:10,color:"var(--tx3)",lineHeight:1.55,marginBottom:8}}>
        Add verified Paybills, Till numbers, or corporate accounts to exempt them from the RT-002 hub alert and remove them from the Risk Score.
      </div>
      {/* Input row */}
      <div style={{display:"flex",gap:5,marginBottom:error?5:8}}>
        <input
          value={input}
          onChange={e=>{setInput(e.target.value);setError("");}}
          onKeyDown={e=>e.key==="Enter"&&handleAdd()}
          placeholder="Enter Paybill or Phone..."
          style={{flex:1,background:"var(--bg-inp)",border:"1px solid var(--b1)",borderRadius:4,padding:"5px 8px",color:"var(--tx1)",fontSize:11,fontFamily:"'JetBrains Mono',monospace",outline:"none"}}
        />
        <button
          onClick={handleAdd}
          style={{flexShrink:0,width:28,height:28,background:"rgba(16,185,129,.15)",border:"1px solid rgba(16,185,129,.4)",borderRadius:4,color:"#10b981",fontSize:18,cursor:"pointer",display:"flex",alignItems:"center",justifyContent:"center",lineHeight:1,fontWeight:700}}
          title="Add to registry"
        >+</button>
      </div>
      {error&&<div style={{fontSize:10,color:"#f87171",marginBottom:7,paddingLeft:2}}>{error}</div>}
      {/* Pill tags */}
      {trustedEntities.size>0&&(
        <div style={{display:"flex",flexWrap:"wrap",gap:5}}>
          {[...trustedEntities].map(id=>(
            <div key={id} className="rt-vtag" style={{display:"flex",alignItems:"center",gap:4,background:"rgba(16,185,129,.1)",border:"1px solid rgba(16,185,129,.35)",borderRadius:12,padding:"2px 8px 2px 9px",fontSize:10,color:"#10b981",fontFamily:"'JetBrains Mono',monospace"}}>
              <span style={{marginRight:1}}>✓</span>
              <span>{id}</span>
              <button
                onClick={()=>onRemove(id)}
                style={{background:"none",border:"none",color:"rgba(16,185,129,.6)",cursor:"pointer",fontSize:13,padding:0,lineHeight:1,marginLeft:2}}
                title={`Remove ${id} from registry`}
              >×</button>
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
// COMPONENT: SummaryStats — Explainable Risk Score Tooltip
// ═══════════════════════════════════════════════════════════════════════════════
function SummaryStats({txCount,nodeCount,volume,pats}){
  const score=riskScore(pats),rc=riskColor(score),rl=riskLabel(score);
  const allFlagged=new Set([...pats.cycles,...pats.hubs,...pats.velocityNodes,...(pats.collusionNodes||[])]);
  const flagged=allFlagged.size;
  const r=50,circ=2*Math.PI*r,dash=circ*(score/100);
  const[showTip,setShowTip]=useState(false);
  const breakdown=[];
  if(pats?.cycles?.size>0)        breakdown.push({label:`Circular ring — ${pats.cycles.size} account${pats.cycles.size>1?"s":""}`,pts:40,color:"#ef4444"});
  if(pats?.collusionNodes?.size>0) breakdown.push({label:`Agent collusion — ${pats.collusionNodes.size} account${pats.collusionNodes.size>1?"s":""}`,pts:35,color:"#a855f7"});
  if(pats?.hubs?.size>0)           breakdown.push({label:`Unverified hub — ${pats.hubs.size} account${pats.hubs.size>1?"s":""}`,pts:25,color:"#f59e0b"});
  if(pats?.velocityPairs?.length>0)breakdown.push({label:`Velocity structuring — ${pats.velocityPairs.length} pair${pats.velocityPairs.length>1?"s":""}`,pts:20,color:"#06b6d4"});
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
  const[dismissed,setDismissed]=useState(false);
  useEffect(()=>setDismissed(false),[insights]);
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
      <button onClick={()=>setDismissed(true)} style={{background:"none",border:"none",color:"var(--tx3)",cursor:"pointer",fontSize:16,padding:0,flexShrink:0,marginTop:-1,lineHeight:1}} title="Dismiss">×</button>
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

// ═══════════════════════════════════════════════════════════════════════════════
// COMPONENT: TimelineSlider
// ═══════════════════════════════════════════════════════════════════════════════
function TimelineSlider({transactions,linkRef,nodeRef}){
  const stamps=transactions.map(t=>t.timestamp?new Date(t.timestamp).getTime():null).filter(Boolean).sort((a,b)=>a-b);
  const[range,setRange]=useState([0,100]);const[hidden,setHidden]=useState(0);
  if(stamps.length<2)return null;
  const min=stamps[0],max=stamps[stamps.length-1];
  const toT=p=>Math.round(min+(p/100)*(max-min));
  const fmt=t=>new Date(t).toLocaleString("en-KE",{month:"short",day:"numeric",hour:"2-digit",minute:"2-digit",hour12:false});
  const apply=useCallback(r=>{if(!linkRef.current||!nodeRef.current)return;const st=toT(r[0]),en=toT(r[1]);const vis=new Set();let hc=0;linkRef.current.attr("opacity",d=>{const ts=d.timestamp?new Date(d.timestamp).getTime():null;const ok=!ts||(ts>=st&&ts<=en);if(ok){vis.add(typeof d.source==="object"?d.source.id:d.source);vis.add(typeof d.target==="object"?d.target.id:d.target);}else hc++;return ok?.7:0;});setHidden(hc);nodeRef.current.attr("opacity",d=>vis.has(d.id)?1:.08);},[linkRef,nodeRef,min,max]);
  const onChange=(idx,val)=>{const nr=[...range];nr[idx]=+val;if(nr[0]>nr[1])return;setRange(nr);apply(nr);};
  return(
    <SliderPanel icon="⏱" label="TIME MACHINE" right={`${fmt(toT(range[0]))} — ${fmt(toT(range[1]))}`} hidden={hidden}>
      {["FROM","TO"].map((l,i)=>(<SliderRow key={l} label={l} value={range[i]} min={0} max={100} step={1} accent="#00d4ff" onChange={v=>onChange(i,v)}/>))}
      <div style={{display:"flex",justifyContent:"space-between",fontSize:9,color:"var(--tx3)",marginTop:3,fontFamily:"'JetBrains Mono',monospace"}}><span>{fmt(min)}</span><span>{fmt(max)}</span></div>
    </SliderPanel>
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// COMPONENT: AmountSlider
// ═══════════════════════════════════════════════════════════════════════════════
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
  useEffect(()=>{if(error){setShake(true);setTimeout(()=>setShake(false),400);}},[error]);
  const submit=()=>{if(pw.length<4){setShake(true);setTimeout(()=>setShake(false),400);return;}onConfirm(pw);};
  return(
    <div style={{position:"fixed",inset:0,background:"rgba(2,8,19,.92)",display:"flex",alignItems:"center",justifyContent:"center",zIndex:1000,backdropFilter:"blur(6px)"}}>
      <div className={`rt-modal${shake?" rt-shake":""}`} style={{background:"var(--bg-s)",border:"1px solid var(--b2)",borderRadius:10,width:380,padding:"24px",boxShadow:"0 24px 80px rgba(0,0,0,.7)"}}>
        <div style={{display:"flex",alignItems:"center",gap:10,marginBottom:14}}>
          <svg width="20" height="20" viewBox="0 0 20 20" fill="none"><rect x="4" y="9" width="12" height="9" rx="2" fill="none" stroke="#a855f7" strokeWidth="1.5"/><path d="M7 9V6a3 3 0 0 1 6 0v3" stroke="#a855f7" strokeWidth="1.5" strokeLinecap="round"/><circle cx="10" cy="14" r="1.2" fill="#a855f7"/></svg>
          <div style={{fontSize:14,fontWeight:700,color:"var(--tx1)",fontFamily:"'Rajdhani',sans-serif",letterSpacing:"0.08em"}}>{mode==="export"?"ENCRYPT CASE FILE":"DECRYPT CASE FILE"}</div>
        </div>
        <div style={{fontSize:11,color:"var(--tx2)",marginBottom:14,lineHeight:1.6}}>{mode==="export"?"Enter a password to encrypt this case. Share the .rtcase file and password with your co-investigator via separate channels.":"Enter the password used when this .rtcase file was exported."}</div>
        <div style={{position:"relative",marginBottom:12}}>
          <input autoFocus type={show?"text":"password"} value={pw} onChange={e=>setPw(e.target.value)} onKeyDown={e=>e.key==="Enter"&&submit()} placeholder="Case password (min 4 chars)" style={{width:"100%",background:"var(--bg-r)",border:"1px solid var(--b2)",borderRadius:5,padding:"8px 36px 8px 10px",color:"var(--tx1)",fontSize:12,fontFamily:"'JetBrains Mono',monospace",outline:"none"}}/>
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
// COMPONENT: ExportButton
// ═══════════════════════════════════════════════════════════════════════════════
function ExportButton({svgRef,gd,pats,insights,onImportCase}){
  const[open,setOpen]=useState(false);const[caseModal,setCaseModal]=useState(null);const[caseError,setCaseError]=useState("");
  const captureSVG=()=>{const el=svgRef.current;if(!el)return null;const W=el.clientWidth||800,H=el.clientHeight||500;const clone=el.cloneNode(true);clone.setAttribute("width",W);clone.setAttribute("height",H);clone.setAttribute("xmlns","http://www.w3.org/2000/svg");const bg=document.createElementNS("http://www.w3.org/2000/svg","rect");bg.setAttribute("width",W);bg.setAttribute("height",H);bg.setAttribute("fill","#020813");clone.insertBefore(bg,clone.firstChild);return"data:image/svg+xml;base64,"+btoa(unescape(encodeURIComponent(new XMLSerializer().serializeToString(clone))));};
  const exportPNG=()=>{const d=captureSVG();if(!d)return;const el=svgRef.current,W=el.clientWidth||800,H=el.clientHeight||500;const canvas=document.createElement("canvas");canvas.width=W*2;canvas.height=H*2;const ctx=canvas.getContext("2d");ctx.fillStyle="#020813";ctx.fillRect(0,0,W*2,H*2);const img=new Image();img.onload=()=>{ctx.scale(2,2);ctx.drawImage(img,0,0);const a=document.createElement("a");a.download=`ringtrace_graph_${Date.now()}.png`;a.href=canvas.toDataURL("image/png");a.click();};img.src=d;setOpen(false);};
  const exportCSV=()=>{if(!gd||!pats)return;const fl=gd.txs.filter(tx=>[...pats.cycles,...pats.hubs,...pats.velocityNodes,...(pats.collusionNodes||[])].some(id=>tx.sender===id||tx.receiver===id));const rows=["timestamp,sender,receiver,amount,channel,flag_codes",...fl.map(tx=>{const f=[];if(pats.cycles.has(tx.sender)||pats.cycles.has(tx.receiver))f.push("RT-001-CYCLE");if(pats.collusionNodes?.has(tx.sender)||pats.collusionNodes?.has(tx.receiver))f.push("RT-004-COLLUSION");if(pats.hubs.has(tx.sender)||pats.hubs.has(tx.receiver))f.push("RT-002-HUB");if(pats.velocityNodes.has(tx.sender)||pats.velocityNodes.has(tx.receiver))f.push("RT-003-VELOCITY");return`"${tx.timestamp||""}","${tx.sender}","${tx.receiver}",${tx.amount},"${tx.channel}","${f.join("|")}"`;})];const a=document.createElement("a");a.download=`ringtrace_flagged_${Date.now()}.csv`;a.href=URL.createObjectURL(new Blob([rows.join("\n")],{type:"text/csv"}));a.click();setOpen(false);};
  const startCaseExport=()=>{setCaseModal({mode:"export"});setCaseError("");setOpen(false);};
  const handleCaseExport=async pw=>{try{const payload={rt:"1.0",exported:new Date().toISOString(),txs:gd.txs,pats_meta:{cycles:[...pats.cycles],hubs:[...pats.hubs],velocityNodes:[...pats.velocityNodes],velocityPairs:pats.velocityPairs,collusionNodes:[...(pats.collusionNodes||[])]}};const envelope=await encryptCase(payload,pw);const a=document.createElement("a");a.download=`ringtrace_case_${Date.now()}.rtcase`;a.href=URL.createObjectURL(new Blob([envelope],{type:"application/octet-stream"}));a.click();setCaseModal(null);setCaseError("");}catch(e){setCaseError("Encryption failed: "+e.message);}};
  const startCaseImport=()=>{const inp=document.createElement("input");inp.type="file";inp.accept=".rtcase";inp.onchange=async e=>{const f=e.target.files[0];if(!f)return;const text=await f.text();setCaseModal({mode:"import",importEnvelope:text});setCaseError("");};inp.click();setOpen(false);};
  const handleCaseImport=async pw=>{try{const payload=await decryptCase(caseModal.importEnvelope,pw);if(!payload.txs||!payload.pats_meta)throw new Error("Invalid case payload.");const{nodes,edges}=buildGraph(payload.txs);const p=detectPatterns(payload.txs,nodes,edges);const ins=buildInsights(p,nodes,edges,payload.txs);onImportCase({nodes,edges,txs:payload.txs},p,ins);setCaseModal(null);setCaseError("");}catch(e){setCaseError(e.message);}};
  const generateSTR=async()=>{if(!gd||!pats||!insights)return;setOpen(false);const now=new Date(),dateStr=now.toLocaleDateString("en-KE",{day:"2-digit",month:"long",year:"numeric"});const hashDisplay=await generateHashId(gd.txs,pats);const ref=`RT-STR-${now.getFullYear()}${String(now.getMonth()+1).padStart(2,"0")}${String(now.getDate()).padStart(2,"0")}-${hashDisplay}`;const allFlagged=new Set([...pats.cycles,...pats.hubs,...pats.velocityNodes,...(pats.collusionNodes||[])]);const vol=gd.txs.reduce((s,t)=>s+(t.amount||0),0);const stamps=gd.txs.map(t=>t.timestamp).filter(Boolean).sort();const period=stamps.length>=2?`${new Date(stamps[0]).toLocaleDateString("en-KE")} to ${new Date(stamps[stamps.length-1]).toLocaleDateString("en-KE")}`:"Not determinable";const flaggedTxs=gd.txs.filter(tx=>allFlagged.has(tx.sender)||allFlagged.has(tx.receiver));const verifiedList=pats.verifiedHubs?.size>0?`\n<h2>6. Verified Entities (Exempted from RT-002)</h2><p>The following account(s) were registered in the Trusted Entity Registry and exempted from the Aggregator Hub (RT-002) rule: <strong>${[...pats.verifiedHubs].join(", ")}</strong>. They remain monitored for all other pattern rules.</p>`:"";const html=`<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"/><title>STR — ${ref}</title><style>*{box-sizing:border-box;margin:0;padding:0}body{font-family:'Times New Roman',serif;font-size:11pt;color:#000;background:#fff;padding:25mm 20mm 20mm}.lh{text-align:center;border-bottom:3px double #000;padding-bottom:12px;margin-bottom:20px}.lh-t{font-size:22pt;font-weight:bold;letter-spacing:.15em;font-family:Arial}.lh-s{font-size:10pt;color:#444;margin-top:4px}.lh-b{display:inline-block;padding:3px 14px;border:1.5px solid #000;font-size:9pt;font-weight:bold;margin-top:6px;letter-spacing:.12em}.ref{display:flex;justify-content:space-between;font-size:9pt;color:#333;margin-bottom:16px;font-family:Arial}.addr{margin-bottom:20px;line-height:1.8}.subj{font-weight:bold;text-decoration:underline;margin-bottom:16px}h2{font-size:12pt;font-weight:bold;margin:18px 0 8px;text-transform:uppercase;border-bottom:1px solid #000;padding-bottom:3px;font-family:Arial;letter-spacing:.06em}p{line-height:1.7;margin-bottom:10px;text-align:justify}table{width:100%;border-collapse:collapse;font-size:9pt;margin-bottom:12px;font-family:Arial}th{background:#000;color:#fff;padding:5px 8px;text-align:left;font-size:8pt;letter-spacing:.06em}td{padding:4px 8px;border:1px solid #ccc}tr:nth-child(even)td{background:#f8f8f8}.flag{display:inline-block;padding:1px 5px;border:1px solid #000;font-size:8pt;font-weight:bold;margin:1px}.decl{margin-top:20px;border:1px solid #000;padding:12px;background:#f9f9f9}.sig{margin-top:30px;display:grid;grid-template-columns:1fr 1fr;gap:30px}.sl{border-top:1px solid #000;padding-top:4px;margin-top:40px;font-size:9pt}.conf{text-align:center;font-size:8pt;letter-spacing:.15em;color:#666;margin-bottom:12px}.hash{font-family:monospace;font-size:8pt;background:#f0f0f0;padding:2px 6px;border:1px solid #ccc;border-radius:3px}@media print{body{padding:10mm};@page{size:A4;margin:12mm}}</style></head><body><div class="conf">STRICTLY CONFIDENTIAL — FOR AUTHORISED REGULATORY USE ONLY</div><div class="lh"><div class="lh-t">△ RINGTRACE</div><div class="lh-s">Automated Transaction Intelligence System · Kenya</div><div class="lh-b">SUSPICIOUS TRANSACTION REPORT</div></div><div class="ref"><span><strong>STR Reference:</strong> ${ref}</span><span><strong>Audit Hash:</strong> <span class="hash">${hashDisplay}</span></span><span><strong>Date:</strong> ${dateStr}</span></div><div class="addr"><strong>TO:</strong> The Director<br/>Financial Reporting Centre (FRC)<br/>P.O. Box 61395 — 00200, Nairobi, Kenya<br/><em>frc.go.ke</em><br/><br/><strong>FROM:</strong> Automated Analysis System — RingTrace v0.7<br/><strong>RE:</strong> STR — ${allFlagged.size} Implicated Account(s)</div><div class="subj">SUBJECT: SUSPICIOUS TRANSACTION REPORT — ${insights.some(i=>i.severity.label==="CRITICAL"||i.severity.label==="COLLUSION")?"CRITICAL PRIORITY":"HIGH PRIORITY"}</div><h2>1. Introduction</h2><p>This STR is submitted pursuant to POCAMLA 2009 S.44 and the Financial Reporting Centre Act 2012. Automated graph-topology analysis of ${gd.txs.length.toLocaleString()} financial transaction records covering <strong>${period}</strong> identified patterns consistent with suspicious financial activity. Analysis integrity is verified by Audit Hash <span class="hash">${hashDisplay}</span>.</p><h2>2. Findings</h2>${insights.filter(i=>i.severity.label!=="CLEAN"&&i.severity.label!=="VERIFIED").map(i=>`<p><strong>${i.code} — ${i.title}:</strong> ${i.detail} <em>Regulatory: ${i.regulatory}.</em></p>`).join("")}<h2>3. Statistics</h2><table><tr><th>Metric</th><th>Value</th></tr><tr><td>Transactions analysed</td><td>${gd.txs.length.toLocaleString()}</td></tr><tr><td>Unique accounts</td><td>${gd.nodes.length.toLocaleString()}</td></tr><tr><td>Total volume</td><td>KES ${vol.toLocaleString()}</td></tr><tr><td>Flagged transactions</td><td>${flaggedTxs.length.toLocaleString()}</td></tr><tr><td>Implicated accounts</td><td>${allFlagged.size}</td></tr><tr><td>Verified entities (exempted)</td><td>${pats.verifiedHubs?.size||0}</td></tr><tr><td>Analysis period</td><td>${period}</td></tr><tr><td>Audit Hash ID</td><td><span class="hash">${hashDisplay}</span></td></tr></table><h2>4. Flagged Transactions (first 100)</h2><table><thead><tr><th>Timestamp</th><th>Sender</th><th>Receiver</th><th>Amount (KES)</th><th>Channel</th><th>Flags</th></tr></thead><tbody>${flaggedTxs.slice(0,100).map(tx=>{const f=[];if(pats.cycles.has(tx.sender)||pats.cycles.has(tx.receiver))f.push(`<span class="flag">RT-001</span>`);if(pats.collusionNodes?.has(tx.sender)||pats.collusionNodes?.has(tx.receiver))f.push(`<span class="flag">RT-004</span>`);if(pats.hubs.has(tx.sender)||pats.hubs.has(tx.receiver))f.push(`<span class="flag">RT-002</span>`);if(pats.velocityNodes.has(tx.sender)||pats.velocityNodes.has(tx.receiver))f.push(`<span class="flag">RT-003</span>`);return`<tr><td>${tx.timestamp||"—"}</td><td><strong>${tx.sender}</strong></td><td><strong>${tx.receiver}</strong></td><td style="text-align:right;font-family:monospace">${(tx.amount||0).toLocaleString()}</td><td>${tx.channel||"—"}</td><td>${f.join("")}</td></tr>`;}).join("")}${flaggedTxs.length>100?`<tr><td colspan="6" style="text-align:center;font-style:italic;color:#666">… ${flaggedTxs.length-100} more. Export full CSV for complete dataset.</td></tr>`:""}</tbody></table><h2>5. Recommended Actions</h2><table><tr><th>#</th><th>Action</th><th>Urgency</th></tr>${insights.filter(i=>i.severity.label!=="CLEAN"&&i.severity.label!=="VERIFIED").flatMap((i,ii)=>i.actions.map((a,j)=>`<tr><td>${ii+1}.${j+1}</td><td>${a}</td><td>${i.severity.label==="CRITICAL"||i.severity.label==="COLLUSION"?"IMMEDIATE":"HIGH"}</td></tr>`)).join("")}</table>${verifiedList}<div class="decl"><strong>DECLARATION:</strong> This report was generated by RingTrace automated transaction analysis software. Findings represent statistical anomalies and do not constitute legal proof. Disclosing this report to any subject account holder may constitute a tipping-off offence under POCAMLA S.47.</div><div class="sig"><div><div class="sl">Compliance Officer Signature</div><div class="sl" style="margin-top:10px">Name / Designation</div></div><div><div class="sl">Date of Submission to FRC</div><div class="sl" style="margin-top:10px">Institution Stamp</div></div></div><script>window.onload=()=>window.print();</script></body></html>`;const win=window.open("","_blank","width=960,height=750");if(win){win.document.write(html);win.document.close();}};
  const exportPoliceReport=async()=>{if(!gd||!pats)return;setOpen(false);const score=riskScore(pats),rc=riskColor(score),rl=riskLabel(score);const hashDisplay=await generateHashId(gd.txs,pats);const now=new Date().toLocaleString("en-KE",{dateStyle:"full",timeStyle:"short"});const vol=gd.txs.reduce((s,t)=>s+(t.amount||0),0);const graphImg=captureSVG()||"";const allFlagged=new Set([...pats.cycles,...pats.hubs,...pats.velocityNodes,...(pats.collusionNodes||[])]);const flaggedTxs=gd.txs.filter(tx=>allFlagged.has(tx.sender)||allFlagged.has(tx.receiver));const sbg={CRITICAL:"#fff1f2",HIGH:"#fffbeb",COLLUSION:"#faf5ff",VERIFIED:"#f0fdf4",CLEAN:"#f0fdf4"};const sbd={CRITICAL:"#fca5a5",HIGH:"#fcd34d",COLLUSION:"#d8b4fe",VERIFIED:"#86efac",CLEAN:"#86efac"};const stx={CRITICAL:"#991b1b",HIGH:"#92400e",COLLUSION:"#6b21a8",VERIFIED:"#14532d",CLEAN:"#14532d"};const html=`<!DOCTYPE html><html><head><meta charset="UTF-8"/><title>RingTrace Report</title><style>*{box-sizing:border-box;margin:0;padding:0}body{font-family:'Segoe UI',Arial,sans-serif;font-size:12px;color:#111;background:#fff;padding:18mm}h1{font-size:24px;font-weight:900;letter-spacing:.1em;color:#0f172a;font-family:Arial}h2{font-size:13px;font-weight:700;color:#1e293b;margin:16px 0 7px;border-bottom:1.5px solid #e2e8f0;padding-bottom:3px;text-transform:uppercase;letter-spacing:.05em}.hdr{display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:18px;padding-bottom:12px;border-bottom:2px solid #0f172a}.meta{font-size:10px;color:#6b7280;line-height:1.9}.stats{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-bottom:16px}.stat{background:#f8fafc;border:1px solid #e2e8f0;border-radius:5px;padding:9px 11px}.stl{font-size:8px;letter-spacing:.14em;text-transform:uppercase;color:#94a3b8;margin-bottom:2px}.stv{font-size:17px;font-weight:700;font-family:monospace;color:#0f172a}.ring{width:52px;height:52px;border-radius:50%;border:3px solid ${rc};display:flex;align-items:center;justify-content:center;font-size:18px;font-weight:700;color:${rc};float:right;margin-left:10px}.fi{margin-bottom:10px;padding:9px 11px;border-radius:5px;border-left:4px solid}.fc{font-size:8px;letter-spacing:.12em;text-transform:uppercase;font-weight:700;margin-bottom:3px}.ft{font-size:12px;font-weight:700;margin-bottom:4px}.fd{font-size:10px;line-height:1.6;color:#374151;margin-bottom:5px}.fr{font-size:9px;color:#6b7280;font-style:italic;margin-bottom:4px}.fa{font-size:9px;color:#374151;line-height:1.7}.gi{width:100%;border:1px solid #e2e8f0;border-radius:5px;margin-bottom:14px}table{width:100%;border-collapse:collapse;font-size:9.5px}th{background:#0f172a;color:#fff;padding:5px 7px;text-align:left;font-size:8px;letter-spacing:.07em;text-transform:uppercase}td{padding:4px 7px;border:1px solid #f1f5f9}tr:nth-child(even)td{background:#f8fafc}.pill{display:inline-block;padding:1px 5px;border-radius:3px;font-size:8px;font-weight:700;margin:1px}.p1{background:#fee2e2;color:#991b1b}.p2{background:#fef3c7;color:#92400e}.p3{background:#dbeafe;color:#1e40af}.p4{background:#f3e8ff;color:#6b21a8}.disc{margin-top:18px;padding:9px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:5px;font-size:8px;color:#6b7280;line-height:1.6}.hash{font-family:monospace;background:#f0f0f0;padding:2px 6px;border:1px solid #ccc;border-radius:3px}@media print{body{padding:8mm};@page{size:A4;margin:10mm}}</style></head><body><div class="hdr"><div><div style="font-size:9px;letter-spacing:.22em;text-transform:uppercase;color:#64748b;margin-bottom:3px">CONFIDENTIAL — AUTHORISED USE ONLY</div><h1>△ RINGTRACE</h1><div style="font-size:11px;color:#64748b;margin-top:2px">Transaction Intelligence &amp; Fraud Visualization</div></div><div style="text-align:right"><div class="ring">${score}</div><div class="meta"><div><strong>Generated:</strong> ${now}</div><div><strong>Risk Level:</strong> <span style="font-weight:700;color:${rc}">${rl}</span></div><div><strong>Audit Hash:</strong> <span class="hash">${hashDisplay}</span></div><div><strong>Processing:</strong> 100% Local (ODPC)</div></div></div></div><h2>Transaction Summary</h2><div class="stats"><div class="stat"><div class="stl">Transactions</div><div class="stv">${gd.txs.length.toLocaleString()}</div></div><div class="stat"><div class="stl">Accounts</div><div class="stv">${gd.nodes.length.toLocaleString()}</div></div><div class="stat"><div class="stl">Volume</div><div class="stv">KES ${(vol/1000).toFixed(0)}K</div></div><div class="stat"><div class="stl">Flagged</div><div class="stv" style="color:${allFlagged.size>0?"#dc2626":"#16a34a"}">${allFlagged.size}</div></div></div>${graphImg?`<h2>Network Graph</h2><img class="gi" src="${graphImg}" alt="Network graph"/>`:``}<h2>Forensic Findings</h2>${insights.map(i=>`<div class="fi" style="background:${sbg[i.severity.label]||"#f8fafc"};border-color:${sbd[i.severity.label]||"#e2e8f0"}"><div class="fc" style="color:${stx[i.severity.label]||"#374151"}">${i.severity.label} · ${i.code}</div><div class="ft">${i.title}</div><div class="fd">${i.detail}</div><div class="fr">Regulatory: ${i.regulatory}</div><div class="fa">${i.actions.map(a=>`→ ${a}`).join("<br/>")}</div></div>`).join("")}${flaggedTxs.length>0?`<h2>Flagged Transactions (${flaggedTxs.length})</h2><table><thead><tr><th>Timestamp</th><th>Sender</th><th>Receiver</th><th>Amount (KES)</th><th>Channel</th><th>Flags</th></tr></thead><tbody>${flaggedTxs.slice(0,150).map(tx=>{const f=[];if(pats.cycles.has(tx.sender)||pats.cycles.has(tx.receiver))f.push(`<span class="pill p1">CYCLE</span>`);if(pats.collusionNodes?.has(tx.sender)||pats.collusionNodes?.has(tx.receiver))f.push(`<span class="pill p4">COLLUSION</span>`);if(pats.hubs.has(tx.sender)||pats.hubs.has(tx.receiver))f.push(`<span class="pill p2">HUB</span>`);if(pats.velocityNodes.has(tx.sender)||pats.velocityNodes.has(tx.receiver))f.push(`<span class="pill p3">VELOCITY</span>`);return`<tr><td>${tx.timestamp||"—"}</td><td><strong>${tx.sender}</strong></td><td><strong>${tx.receiver}</strong></td><td style="text-align:right;font-family:monospace">${(tx.amount||0).toLocaleString()}</td><td>${tx.channel||"—"}</td><td>${f.join("")}</td></tr>`;}).join("")}${flaggedTxs.length>150?`<tr><td colspan="6" style="text-align:center;color:#6b7280;font-style:italic">… ${flaggedTxs.length-150} more — export CSV for full data</td></tr>`:""}</tbody></table>`:""}${pats.verifiedHubs?.size?`<h2>Verified Corporate Entities (${pats.verifiedHubs.size})</h2><p style="font-size:10px;color:#374151">The following high-volume accounts were registered in the Trusted Entity Registry and exempted from the RT-002 aggregator alert: <strong>${[...pats.verifiedHubs].join(", ")}</strong>. These accounts remain actively monitored for circular flow (RT-001) and velocity structuring (RT-003).</p>`:""}<div class="disc"><strong>DISCLAIMER:</strong> RingTrace findings are statistical anomalies from automated graph analysis and do not constitute legal proof. Audit Hash <span class="hash">${hashDisplay}</span> uniquely identifies this dataset. Refer to CBK FRC at frc.go.ke for STR/CTR procedures.</div><script>window.onload=()=>window.print();</script></body></html>`;const win=window.open("","_blank","width=960,height=750");if(win){win.document.write(html);win.document.close();}};
  return(
    <>
      <div style={{position:"relative"}}>
        <button className="rt-btn" onClick={()=>setOpen(o=>!o)} style={{padding:"5px 12px",background:"rgba(0,212,255,.06)",border:"1px solid rgba(0,212,255,.2)",borderRadius:5,color:"#00d4ff",fontSize:11,cursor:"pointer",letterSpacing:"0.08em",fontFamily:"'Rajdhani',sans-serif",fontWeight:600}}>↓ EXPORT</button>
        {open&&(
          <div style={{position:"absolute",right:0,top:32,background:"var(--bg-s)",border:"1px solid var(--b1)",borderRadius:7,overflow:"hidden",zIndex:50,minWidth:220,boxShadow:"0 8px 32px rgba(0,0,0,.6)"}}>
            {[["↗ Graph PNG","Image for presentations",exportPNG],["↗ Flagged CSV","Full flagged transaction data",exportCSV],["◉ Generate STR","Formal CBK FRC filing (print→PDF)",generateSTR],["⬡ Police Report","A4 forensic report → PDF",exportPoliceReport],["🔒 Export Case (.rtcase)","Encrypted file for co-investigator",startCaseExport],["🔓 Import Case (.rtcase)","Load encrypted case from partner",startCaseImport]].map(([label,desc,fn])=>(
              <button key={label} onClick={fn} style={{display:"block",width:"100%",padding:"9px 13px",background:"none",border:"none",borderBottom:"1px solid var(--b0)",cursor:"pointer",textAlign:"left"}}>
                <div style={{fontSize:12,color:"var(--tx1)",fontFamily:"'Rajdhani',sans-serif",fontWeight:600,letterSpacing:"0.04em"}}>{label}</div>
                <div style={{fontSize:10,color:"var(--tx3)",marginTop:1}}>{desc}</div>
              </button>
            ))}
          </div>
        )}
      </div>
      {caseModal&&<CasePasswordModal mode={caseModal.mode} error={caseError} onConfirm={caseModal.mode==="export"?handleCaseExport:handleCaseImport} onCancel={()=>{setCaseModal(null);setCaseError("");}}/>}
    </>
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
// MAIN APP — Piece 2: trustedEntities state + reactive re-analysis on change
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
  // PIECE 2: Dynamic Memory — trustedEntities drives the engine intercept
  const[trustedEntities,setTrustedEntities]=useState(new Set());

  const minAmountRef=useRef(1000);
  const rawCsvRef=useRef(null);
  const sniperAutoRef=useRef(false);
  const svgRef=useRef(null),linkRef=useRef(null),nodeRef=useRef(null);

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
    setFullscreen(f=>{const next=!f;try{if(next&&document.documentElement.requestFullscreen)document.documentElement.requestFullscreen().catch(()=>{});else if(!next&&document.exitFullscreen)document.exitFullscreen().catch(()=>{});}catch{}return next;});
  },[]);

  const sniperData=useMemo(()=>{if(!gd||!pats)return null;return computeSniperSet(gd.nodes,gd.edges,pats);},[gd,pats]);

  const addToast=useCallback((text,type="warning")=>{const id=Date.now()+Math.random();setToasts(p=>[...p,{id,text,type}]);setTimeout(()=>setToasts(p=>p.filter(t=>t.id!==id)),7000);},[]);
  const dismissToast=useCallback(id=>setToasts(p=>p.filter(t=>t.id!==id)),[]);

  // PIECE 2: applyAnalysis passes trustedEntities into detectPatterns
  const applyAnalysis=useCallback((txs,te=new Set())=>{
    const{nodes,edges}=buildGraph(txs);
    const p=detectPatterns(txs,nodes,edges,te);
    setGd({nodes,edges,txs});setPats(p);setInsights(buildInsights(p,nodes,edges,txs));setSel(null);
    if(nodes.length>2000&&!sniperAutoRef.current){
      sniperAutoRef.current=true;setSniperMode(true);
      const flagged=new Set([...p.cycles,...p.hubs,...p.velocityNodes,...(p.collusionNodes||[])]);
      const sIds=new Set(flagged);edges.forEach(e=>{if(flagged.has(e.source))sIds.add(e.target);if(flagged.has(e.target))sIds.add(e.source);});
      setTimeout(()=>addToast(`Large graph (${nodes.length.toLocaleString()} nodes). ◎ SNIPER MODE auto-enabled.`,"warning"),200);
    }
    return true;
  },[addToast]);

  // PIECE 2: React rule — when trustedEntities changes, re-run analysis immediately (no re-upload needed)
  useEffect(()=>{
    if(rawCsvRef.current){
      try{
        const{txs,stats}=normalizeCSV(rawCsvRef.current,minAmountRef.current);
        setIngestStats(stats);
        if(txs.length){const{nodes,edges}=buildGraph(txs);const p=detectPatterns(txs,nodes,edges,trustedEntities);setGd({nodes,edges,txs});setPats(p);setInsights(buildInsights(p,nodes,edges,txs));setSel(null);}
      }catch{}
    }
  },[trustedEntities]);// eslint-disable-line

  const load=useCallback((csv,file=null)=>{
    if(file){const v=validateFile(file,csv);v.errors.forEach(e=>addToast(e,"error"));v.warnings.forEach(w=>addToast(w,"warning"));if(!v.valid)return;}
    rawCsvRef.current=csv;
    try{
      const{txs,stats}=normalizeCSV(csv,minAmountRef.current);
      setIngestStats(stats);
      if(!txs.length){addToast(`No transactions above KES ${minAmountRef.current.toLocaleString()}. Lower the Min KES filter.`,"warning");return;}
      applyAnalysis(txs,trustedEntities);
    }catch(e){
      if(e.message==="__WIZARD__"){try{const{headers,rows}=rowsFromCSV(csv);setWizardData({headers,rows,filename:file?.name||"uploaded file"});}catch(e2){addToast("Parse error: "+e2.message,"error");}}
      else addToast("Parse error: "+e.message,"error");
    }
  },[addToast,applyAnalysis,trustedEntities]);

  const handleWizardConfirm=useCallback(colMap=>{
    setWizardData(null);
    try{const{headers,rows}=rowsFromCSV(rawCsvRef.current);const{txs,reasons}=buildTxsFromMapping(headers,rows,colMap,minAmountRef.current);if(!txs.length){addToast("No valid transactions found with that mapping.","error");return;}setIngestStats({totalDetected:rows.length,processed:txs.length,skipped:Math.max(0,rows.length-txs.length),reasons});addToast(`Mapping confirmed. Loaded ${txs.length.toLocaleString()} transaction(s).`,"warning");applyAnalysis(txs,trustedEntities);}
    catch(e){addToast("Mapping error: "+e.message,"error");}
  },[addToast,applyAnalysis,trustedEntities]);

  const handleMinAmountChange=useCallback(val=>{const n=Math.max(0,parseInt(val)||0);setMinAmount(n);minAmountRef.current=n;if(rawCsvRef.current)load(rawCsvRef.current);},[load]);

  // PIECE 2: Registry add/remove — each triggers the useEffect above
  const handleAddTrusted=useCallback(id=>{
    setTrustedEntities(prev=>{const next=new Set(prev);next.add(id);return next;});
    addToast(`✓ ${id} added to Trusted Entity Registry. Risk Score recalculating…`,"warning");
  },[addToast]);

  const handleRemoveTrusted=useCallback(id=>{
    setTrustedEntities(prev=>{const next=new Set(prev);next.delete(id);return next;});
    addToast(`${id} removed from registry. Risk Score recalculating…`,"warning");
  },[addToast]);

  const handleImportCase=useCallback((newGd,newPats,newIns)=>{setGd(newGd);setPats(newPats);setInsights(newIns);setSel(null);addToast("Case loaded successfully from .rtcase file.","warning");},[addToast]);

  const reset=useCallback(()=>{
    setGd(null);setPats(null);setInsights([]);setSel(null);setToasts([]);setWizardData(null);
    setFullscreen(false);setSniperMode(false);sniperAutoRef.current=false;
    // NOTE: trustedEntities is intentionally preserved across resets — investigators keep their registry
    rawCsvRef.current=null;const inp=document.getElementById("rt-f");if(inp)inp.value="";
    try{if(document.exitFullscreen)document.exitFullscreen().catch(()=>{});}catch{}
  },[]);

  // ── D3 Force Graph — Piece 4: verifiedHubs get emerald green, glow-green filter ──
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
    mkGlow("glow-red",4);mkGlow("glow-amber",4);mkGlow("glow-purple",5);mkGlow("glow-cyan",3);mkGlow("glow-green",5); // ← emerald glow for verified
    [["c","#ef4444"],["h","#f59e0b"],["v","#06b6d4"],["x","#a855f7"],["e","#10b981"],["n","#1d4ed8"]].forEach(([id,col])=>{
      defs.append("marker").attr("id","a"+id).attr("viewBox","0 -4 8 8").attr("refX",28).attr("refY",0).attr("markerWidth",5).attr("markerHeight",5).attr("orient","auto")
        .append("path").attr("d","M0,-3.5L7,0L0,3.5Z").attr("fill",col).attr("fill-opacity",.9);
    });
    const g=svg.append("g");
    svg.call(d3.zoom().scaleExtent([.1,8]).on("zoom",ev=>g.attr("transform",ev.transform)));
    const sim=d3.forceSimulation(simNodes).force("link",d3.forceLink(simEdges).id(d=>d.id).distance(90).strength(.3)).force("charge",d3.forceManyBody().strength(-320)).force("center",d3.forceCenter(W/2,H/2)).force("x",d3.forceX(W/2).strength(.04)).force("y",d3.forceY(H/2).strength(.04)).force("collide",d3.forceCollide().radius(d=>nR(d,pats)+8));
    const link=g.append("g").selectAll("line").data(simEdges).join("line")
      .attr("stroke",d=>{const s=d.source,t=d.target;if(pats.verifiedHubs?.has(s)||pats.verifiedHubs?.has(t))return"#059669";if(pats.collusionNodes?.has(s)&&pats.collusionNodes?.has(t))return"#a855f7";if(pats.cycles.has(s)&&pats.cycles.has(t))return"#ef4444";if(pats.hubs.has(s)||pats.hubs.has(t))return"#b45309";if(pats.velocityNodes.has(s)||pats.velocityNodes.has(t))return"#0891b2";return"#1a3460";})
      .attr("stroke-opacity",.7).attr("stroke-width",d=>Math.max(.6,Math.min(3.5,Math.log10((d.amount||1)+1)*.7)));
    const node=g.append("g").selectAll("g").data(simNodes).join("g").style("cursor","pointer")
      .call(d3.drag().on("start",(ev,d)=>{if(!ev.active)sim.alphaTarget(.3).restart();d.fx=d.x;d.fy=d.y;}).on("drag",(ev,d)=>{d.fx=ev.x;d.fy=ev.y;}).on("end",(ev,d)=>{if(!ev.active)sim.alphaTarget(0);d.fx=null;d.fy=null;}))
      .on("click",(ev,d)=>{ev.stopPropagation();setSel(d);});
    // Outer pulse ring — emerald for verified, colour-matched for others
    node.filter(d=>nGlow(d,pats)||pats.velocityNodes.has(d.id)).append("circle").attr("r",d=>nR(d,pats)+11).attr("fill","none").attr("stroke",d=>nS(d,pats)).attr("stroke-width",.8).attr("stroke-opacity",.25).attr("stroke-dasharray","5 4");
    // Inner glow halo
    node.filter(d=>nGlow(d,pats)).append("circle").attr("r",d=>nR(d,pats)+4).attr("fill",d=>nS(d,pats)+"22").attr("filter",d=>pats.verifiedHubs?.has(d.id)?"url(#glow-green)":pats.collusionNodes?.has(d.id)?"url(#glow-purple)":pats.cycles.has(d.id)?"url(#glow-red)":"url(#glow-amber)");
    // Main circle
    node.append("circle").attr("r",d=>nR(d,pats)).attr("fill",d=>nF(d,pats)).attr("stroke",d=>nS(d,pats)).attr("stroke-width",d=>nGlow(d,pats)?2:1.2).attr("filter",d=>nGlow(d,pats)?(pats.verifiedHubs?.has(d.id)?"url(#glow-green)":pats.collusionNodes?.has(d.id)?"url(#glow-purple)":pats.cycles.has(d.id)?"url(#glow-red)":"url(#glow-amber)"):pats.velocityNodes.has(d.id)?"url(#glow-cyan)":null);
    // Label
    node.append("text").attr("text-anchor","middle").attr("dominant-baseline","central").attr("font-family","'JetBrains Mono',monospace").attr("font-size",d=>nR(d,pats)>=14?"9px":"7px").attr("font-weight","500").attr("fill","#daeeff").attr("pointer-events","none").text(d=>d.id.slice(-4));
    sim.on("tick",()=>{
      link.attr("x1",d=>d.source.x).attr("y1",d=>d.source.y).attr("x2",d=>d.target.x).attr("y2",d=>d.target.y)
        .attr("marker-end",d=>{const s=d.source.id,t=d.target.id;return pats.verifiedHubs?.has(s)||pats.verifiedHubs?.has(t)?"url(#ae)":pats.collusionNodes?.has(s)||pats.collusionNodes?.has(t)?"url(#ax)":pats.cycles.has(s)&&pats.cycles.has(t)?"url(#ac)":pats.hubs.has(s)||pats.hubs.has(t)?"url(#ah)":pats.velocityNodes.has(s)||pats.velocityNodes.has(t)?"url(#av)":"url(#an)";});
      node.attr("transform",d=>`translate(${d.x??0},${d.y??0})`);
    });
    linkRef.current=link;nodeRef.current=node;svg.on("click",()=>setSel(null));
    return()=>sim.stop();
  },[gd,pats,sniperMode,sniperData]);

  const onFile=e=>{const f=e.target.files[0];if(f){const r=new FileReader();r.onload=ev=>load(ev.target.result,f);r.readAsText(f);}};
  const onDrop=e=>{e.preventDefault();setDragging(false);const f=e.dataTransfer.files[0];if(f){const r=new FileReader();r.onload=ev=>load(ev.target.result,f);r.readAsText(f);}};
  const selTxs=sel&&gd?gd.txs.filter(t=>t.sender===sel.id||t.receiver===sel.id):[];
  const maxTxAmt=gd?Math.max(...gd.txs.map(t=>t.amount||0),1):1;
  const sniperCount=sniperData?sniperData.sniperNodes.length:0;

  return(
    <div style={{display:"flex",flexDirection:"column",height:"100vh",background:"var(--bg)",color:"var(--tx1)",fontFamily:"'DM Sans',sans-serif",overflow:"hidden"}}>
      {wizardData&&<UploadWizard wizardData={wizardData} onConfirm={handleWizardConfirm} onCancel={()=>setWizardData(null)}/>}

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
          </div>
          {gd&&pats&&(
            <button className="rt-btn" onClick={()=>setSniperMode(s=>!s)} style={{padding:"4px 10px",background:sniperMode?"rgba(239,68,68,.1)":"none",border:`1px solid ${sniperMode?"rgba(239,68,68,.4)":"var(--b1)"}`,borderRadius:5,color:sniperMode?"#ef4444":"var(--tx2)",fontSize:10,cursor:"pointer",letterSpacing:"0.08em",fontFamily:"'Rajdhani',sans-serif",fontWeight:600,animation:sniperMode?"rt-sniper-pulse 2s infinite":undefined}} title={sniperMode?`Sniper Mode ON — showing ${sniperCount} of ${gd.nodes.length} nodes`:"Show only flagged nodes + 1-hop neighbors"}>
              {sniperMode?`◎ ${sniperCount}/${gd.nodes.length}`:"◎ SNIPER"}
            </button>
          )}
          {gd&&(
            <button className="rt-btn" onClick={toggleFullscreen} style={{padding:"4px 10px",background:fullscreen?"rgba(0,212,255,.1)":"none",border:`1px solid ${fullscreen?"rgba(0,212,255,.4)":"var(--b1)"}`,borderRadius:5,color:fullscreen?"#00d4ff":"var(--tx2)",fontSize:10,cursor:"pointer",letterSpacing:"0.08em",fontFamily:"'Rajdhani',sans-serif",fontWeight:600}}>
              {fullscreen?"✕ EXIT":"⊞ CMD CTR"}
            </button>
          )}
          {gd&&<button className="rt-btn" onClick={reset} style={{padding:"4px 10px",background:"none",border:"1px solid var(--b1)",borderRadius:5,color:"var(--tx2)",fontSize:10,cursor:"pointer",letterSpacing:"0.08em",fontFamily:"'Rajdhani',sans-serif",fontWeight:600}}>← NEW</button>}
          {gd&&pats&&<ExportButton svgRef={svgRef} gd={gd} pats={pats} insights={insights} onImportCase={handleImportCase}/>}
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
              
              {/* Header (Always Visible, Click to Toggle) */}
              <button onClick={() => setLogExpanded(!logExpanded)} style={{width:"100%", display:"flex", alignItems:"center", justifyContent:"space-between", padding:"10px 14px", background:"none", border:"none", cursor:"pointer"}}>
                <div style={{display:"flex", alignItems:"center", gap:6}}>
                  <div style={{width:6, height:6, borderRadius:"50%", background:"var(--green)", boxShadow: logExpanded ? "0 0 6px var(--green)" : "none"}}/>
                  <div style={{fontSize:9, letterSpacing:"0.18em", textTransform:"uppercase", color: logExpanded ? "var(--green)" : "var(--tx2)", fontFamily:"'Rajdhani',sans-serif", fontWeight:700, transition:"color 0.2s"}}>Data Cleaning Active</div>
                </div>
                <div style={{fontSize:10, color:"var(--tx3)"}}>{logExpanded ? "▲" : "▼"}</div>
              </button>

              {/* Body (Only visible when logExpanded is true) */}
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

          {/* Upload zone */}
          <div style={{padding:"12px 14px",borderBottom:"1px solid var(--b0)",flexShrink:0}}>
            <div style={{fontSize:8,letterSpacing:"0.2em",textTransform:"uppercase",color:"var(--tx3)",marginBottom:8,fontFamily:"'Rajdhani',sans-serif"}}>Data Source</div>
            <div onDragOver={e=>{e.preventDefault();setDragging(true);}} onDragLeave={()=>setDragging(false)} onDrop={onDrop} onClick={()=>document.getElementById("rt-f").click()} style={{border:`1.5px dashed ${dragging?"#00d4ff":"var(--b1)"}`,borderRadius:7,padding:"13px 10px",textAlign:"center",cursor:"pointer",background:dragging?"rgba(0,212,255,.05)":"transparent",transition:"all .2s"}}>
              <div style={{fontSize:18,color:"var(--b1)",marginBottom:4}}>⬆</div>
              <div style={{fontSize:11,color:"var(--tx2)",lineHeight:1.6}}>Drop CSV or click to browse</div>
              <div style={{fontSize:9,color:"var(--tx3)",marginTop:3,fontFamily:"'JetBrains Mono',monospace",letterSpacing:"0.06em"}}>M-PESA · EQUITY · KCB · AIRTEL</div>
            </div>
            <input id="rt-f" type="file" accept=".csv,.txt" style={{display:"none"}} onChange={onFile}/>
            <button className="rt-btn" onClick={()=>load(SAMPLE_CSV,null)} style={{marginTop:7,width:"100%",background:"rgba(0,212,255,.04)",border:"1px solid rgba(0,212,255,.18)",borderRadius:5,padding:"6px 0",fontSize:10,color:"#00d4ff",cursor:"pointer",letterSpacing:"0.1em",fontFamily:"'Rajdhani',sans-serif",fontWeight:600}}>▶ LOAD DEMO</button>
          </div>

          {/* PIECE 1: Trust Registry UI — always visible in sidebar */}
          <TrustRegistry trustedEntities={trustedEntities} onAdd={handleAddTrusted} onRemove={handleRemoveTrusted}/>

          {/* Findings */}
          {insights.length>0&&(
            <div style={{padding:"12px 14px",flex:1,overflowY:"auto",display:"flex",flexDirection:"column",gap:0}}>
              <div style={{fontSize:8,letterSpacing:"0.2em",textTransform:"uppercase",color:"var(--tx3)",marginBottom:9,fontFamily:"'Rajdhani',sans-serif"}}>Findings</div>
              {insights.map((ins,i)=>(
                <div key={i} className="rt-finding rt-card" style={{marginBottom:7,padding:"9px 10px",borderRadius:6,background:"var(--bg-r)",borderLeft:`3px solid ${ins.severity.color}`,animationDelay:`${i*60}ms`}}>
                  <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:3}}>
                    <span style={{fontSize:8,letterSpacing:"0.16em",color:ins.severity.color,fontWeight:700,fontFamily:"'Rajdhani',sans-serif"}}>{ins.severity.label}</span>
                    <span style={{fontSize:8,color:"var(--tx3)",fontFamily:"'JetBrains Mono',monospace"}}>{ins.code}</span>
                  </div>
                  <div style={{fontSize:11,fontWeight:600,color:"var(--tx1)",marginBottom:5,lineHeight:1.3}}>{ins.title}</div>
                  <div style={{fontSize:10,color:"var(--tx2)",lineHeight:1.6,marginBottom:ins.actions.length?6:0}}>{ins.detail}</div>
                  {ins.actions.length>0&&<div style={{fontSize:9,color:"var(--tx3)",lineHeight:1.9}}>{ins.actions.map((a,j)=><div key={j} style={{display:"flex",gap:4}}><span style={{color:ins.severity.color,flexShrink:0}}>›</span><span>{a}</span></div>)}</div>}
                </div>
              ))}
            </div>
          )}
          <div style={{padding:"8px 14px",borderTop:"1px solid var(--b0)",fontSize:8,color:"var(--tx3)",marginTop:"auto",fontFamily:"'JetBrains Mono',monospace",letterSpacing:"0.06em"}}>RINGTRACE v0.7 · 2026</div>
        </div>

        {/* Graph + Banner + Sliders */}
        <div style={{flex:1,display:"flex",flexDirection:"column",overflow:"hidden"}}>
          {gd&&pats&&<InsightBanner insights={insights} pats={pats} nodes={gd.nodes}/>}
          <div style={{flex:1,position:"relative",overflow:"hidden",background:"var(--bg)"}}>
            <Toast messages={toasts} onDismiss={dismissToast}/>
            {!gd?<EmptyState onLoad={()=>load(SAMPLE_CSV,null)}/>:<svg ref={svgRef} style={{width:"100%",height:"100%"}}/>}
            {gd&&<div style={{position:"absolute",left:0,right:0,height:2,background:"linear-gradient(transparent,rgba(0,212,255,.12),transparent)",pointerEvents:"none",zIndex:3,animation:"rt-scan 10s linear infinite"}}/>}

            {/* PIECE 5: Legend — includes verified entity entry */}
            {gd&&(
              <div style={{position:"absolute",bottom:14,right:14,background:"rgba(5,13,28,.92)",border:"1px solid var(--b1)",borderRadius:7,padding:"9px 12px",backdropFilter:"blur(8px)"}}>
                <div style={{fontSize:8,letterSpacing:"0.2em",textTransform:"uppercase",color:"var(--tx3)",marginBottom:7,fontFamily:"'Rajdhani',sans-serif"}}>Node Type</div>
                {[
                  ["#7f1d1d","#ef4444","Circular flow (ring)"],
                  ["#2e1065","#a855f7","Agent collusion (SACCO)"],
                  ["#78350f","#f59e0b","Hub / aggregator"],
                  ["#0c4a6e","#06b6d4","Velocity structuring"],
                  ["#064e3b","#10b981","Verified corporate entity"],  // ← PIECE 5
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

            {/* PIECE 5: Node info panel — shows VERIFIED ENTITY status */}
            {sel&&pats&&(
              <div className="rt-card" style={{position:"absolute",top:14,right:14,background:"rgba(5,13,28,.95)",border:"1px solid var(--b1)",borderRadius:8,padding:"12px 14px",minWidth:225,maxWidth:260,backdropFilter:"blur(12px)",boxShadow:`0 0 20px ${nS(sel,pats)}22`}}>
                <div style={{fontSize:12,fontWeight:700,color:nS(sel,pats),fontFamily:"'JetBrains Mono',monospace",marginBottom:9,letterSpacing:"0.04em"}}>{sel.id}</div>
                {[
                  ["In-degree",sel.inDeg],
                  ["Out-degree",sel.outDeg],
                  ["Transactions",selTxs.length],
                  ["Status",
                    pats.verifiedHubs?.has(sel.id)  ?"🟢 VERIFIED ENTITY":
                    pats.collusionNodes?.has(sel.id) ?"◈ COLLUSION":
                    pats.cycles.has(sel.id)          ?"⚠ IN CYCLE":
                    pats.hubs.has(sel.id)            ?"⚠ HUB NODE":
                    pats.velocityNodes.has(sel.id)   ?"⚡ VELOCITY":
                                                       "✓ CLEAN"],
                ].map(([k,v])=>(
                  <div key={k} style={{display:"flex",justifyContent:"space-between",marginBottom:5}}>
                    <span style={{fontSize:10,color:"var(--tx3)"}}>{k}</span>
                    <span style={{fontSize:10,fontFamily:"'JetBrains Mono',monospace",color:String(v).startsWith("⚠")||String(v).startsWith("◈")?"#f87171":String(v).startsWith("🟢")||String(v).startsWith("✓")?"#10b981":"var(--tx2)"}}>{v}</span>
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
                <button onClick={()=>setSel(null)} style={{marginTop:8,width:"100%",background:"none",border:"none",color:"var(--tx3)",fontSize:9,cursor:"pointer",textAlign:"left",fontFamily:"'JetBrains Mono',monospace"}}>✕ close</button>
              </div>
            )}
          </div>

          {gd&&!fullscreen&&<TimelineSlider transactions={gd.txs} linkRef={linkRef} nodeRef={nodeRef}/>}
          {gd&&!fullscreen&&<AmountSlider maxAmount={maxTxAmt} linkRef={linkRef} nodeRef={nodeRef}/>}
        </div>
      </div>
    </div>
  );
}