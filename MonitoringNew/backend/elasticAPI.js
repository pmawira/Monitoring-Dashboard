// server.mjs  (Node 18+; ESM)
import fs from "node:fs/promises";
import path from "node:path";
import express from 'express';
import cors from 'cors';
import { match } from "node:assert";

// ───────────────────────────────────────────────────────────────────────────────
// Config
// ───────────────────────────────────────────────────────────────────────────────
const KIBANA_PROXY_URL =
  'http://172.17.40.9:15601/api/console/proxy?path=elma-auth-core-logs-*%2F_search&method=GET';

// ───────────────────────────────────────────────────────────────────────────────
// Elastic helpers (adapted from your script)
// ───────────────────────────────────────────────────────────────────────────────
async function getElasticTransactions({ startDate, endDate, size = 5000 }) {
  const query = {
    size,
    query: {
      range: {
        '@timestamp': {
          gte: startDate,
          lt: endDate,
        },
      },
    },
    sort: [{ '@timestamp': 'asc' }],
  };

  const res = await fetch(KIBANA_PROXY_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'kbn-xsrf': 'true',
    },
    body: JSON.stringify(query),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Elasticsearch proxy error: ${res.status} ${res.statusText} ${errText}`);
  }

  const data = await res.json();
  return data?.hits?.hits ?? [];
}

// unique (corrId, procId) pairs
function findID(hits) {
  const set = new Set();
  const ids = [];
  for (const hit of hits) {
    const f = hit?._source?.fields ?? {};
    const correlationId = f.CorrelationId ?? null;
    const processId = f.ProcessId ?? null;
    const requestId = f.RequestId ?? null;
    const bankId = f.BankID ?? null;
    const customerID = f.CustomerID ?? null;
    const mobileNumber = f.MobileNumber ?? null;
    const requestPath = f.RequestPath ?? null;
    const machineName = f.MachineName ?? null;
    const timestamp = hit._source['@timestamp'] ?? null;
    const hitId = hit._id ?? null;
    const application = f.Application ?? null;

    // const key = `${corrId}|${procId}`;
    // console.log(key);
    // if (!set.has(key)) {
    //   set.add(key);
    //   ids.push({ corrId, procId , RequestId, BankID, CustomerID, MobileNumber, RequestId, MachineName});
    // }
    ids.push({ correlationId, processId , requestId, bankId, customerID, mobileNumber, requestPath, machineName, timestamp, hitId, application});
  }
  return ids;
}

function groupByCorrId(ids){
  const obj = new Map();

  for (const item of ids){
    const key = item.correlationId ?? "null";

    if(!obj.has(key)) obj.set(key, []);

    obj.get(key).push(item);
  }

  return obj;
}

// mathc by corrid and procid
//matching criteria has to be "proc" OR anything else to match by correlation Id
export function getFieldsList(hits, IdObj, matchingCriteria) {
  console.log(`getting matching fields for ${matchingCriteria} in ${IdObj}` );

  const fields = [];

  for (const hit of hits) {
    const f = hit?._source?.fields ?? {};
    const corrId = f.CorrelationId ?? null;
    const procId = f.ProcessId ?? null;
    // console.log("field");
    // console.log(f)

    var check;
    if(matchingCriteria=="proc"){
      check = procId===IdObj.procId;
    }else{
      check = corrId===IdObj.corrId;
    }

    if (check) {
      fields.push(hit._source);
    }
  }

  // console.log("fields");
  // console.log(fields);
  // console.log(IdObj);
  return fields;
}

// return ONLY the display array
function toDisplayArray(fields) {
    const finalObj = [];
    const display = [];
    const serversList = [];

    for (const field of fields) {
        display.push({
        time: field['@timestamp'],
        app: field.fields?.Application ?? null,
        server: field.fields?.MachineName ?? null,
        reqPath: field.fields?.RequestPath ?? null
        });

        const server = field.fields?.MachineName ?? null

        if(server != null ){
        if(!(serversList.includes(server))){
            serversList.push(server);
        }
        }
    }

    finalObj.push({
        procId:fields[0].fields.ProcessId ?? null,
        corrId:fields[0].fields.CorrelationId ?? null,
        servers: serversList,
        numberOfReq:fields.length,
    })

    finalObj.push({display: display})
    return finalObj;
}

// ───────────────────────────────────────────────────────────────────────────────
// Express app
// ───────────────────────────────────────────────────────────────────────────────
const app = express();
app.use(cors());

// GET /api/elastic/display
// Query params:
// - startDate (ISO)  e.g. 2025-10-02T00:00:00+03:00
// - endDate   (ISO)  e.g. 2025-10-03T00:00:00+03:00
// - corrId    (optional) exact match
// - procId    (optional) exact match
// - index     (optional) choose the Nth unique (corrId,procId) if corrId/procId not provided

// gives a json of all process ids and correlation ids
app.get('/api/elastic/IDS', async (req, res) => {
  try {
    const {
      startDate = '2025-10-01T00:00:00+03:00',
      endDate = '2025-10-20T00:00:00+03:00',
      corrId,
      procId,
      index,
      size,
    } = req.query;
    console.log("start date and denddate")
    console.log(startDate, endDate);

    const CACHE_DIR = path.join(process.cwd(), "cache", "elastic");
    const fileName =`${encodeURIComponent(startDate)}&${encodeURIComponent(endDate)}.json`;

    const filePath = path.join(CACHE_DIR, fileName);
    let exists = false;
    console.log(`filepath : ${filePath}`);
    
    try{
      await fs.access(filePath);
      exists = true;
      console.log("file already eists");
    }catch(e){
      exists = false;
      console.log("file doesnot exist");
    }
    
    if(exists==false){
      console.log("mkaing directory");
      await fs.mkdir(CACHE_DIR, {recursive:true});

      const hits = await getElasticTransactions({
        startDate,
        endDate,
        size: size ? Number(size) : undefined,
      });

      if (!hits.length) {
        return res.json([]); // return empty display array
      }

      const ids = findID(hits);
      const corrIdObj = groupByCorrId(ids);
      // console.log(corrIdObj);

      const entries = Array.from(corrIdObj.entries());         // [[key, value], ...]
      const json = JSON.stringify(entries, null, 2);    // human-readable
      await fs.writeFile(filePath, json, "utf8");

      res.json(entries);
    }else{
      console.log("reading ids from file");
      const corrIdObj = await fs.readFile(filePath, "utf8");
      const json = JSON.parse(corrIdObj);
      res.json(json);
    }

    console.log("request parameters for IDs");
    console.log(startDate, endDate, procId, corrId);

    }catch (err) {
    console.error(err);
    res.status(500).json({ error: String(err?.message || err) });
  }
});

app.get('/api/elastic/display', async (req, res) => {
  try {
    const {
     startDate = '2025-10-01T00:00:00+03:00',
      endDate = '2025-10-20T00:00:00+03:00',
      corrId,
      procId,
      index,
      size,
    } = req.query;
    
    console.log("request parameters for display data");
    console.log(startDate, endDate, procId, corrId);

    const CACHE_DIR = path.join(process.cwd(), "cache", "elastic");
    const fileName =`${encodeURIComponent(startDate)}&${encodeURIComponent(endDate)}.json`;

    const filePath = path.join(CACHE_DIR, fileName);
    let exists = false;
    console.log(`filepath : ${filePath}`);
    
    try{
      await fs.access(filePath);
      exists = true;
      console.log("file already eists");
    }catch(e){
      exists = false;
      console.log("file doesnot exist");
    }
    
    // if(exists===true){
    //   const ids = await fs.readFile(filePath);
    //   console.log("read from file");
    //   console.log(` type of data read from file ${typeof(data)}`);
    // }else{

      const hits = await getElasticTransactions({ startDate,
        endDate,
        size: size ? Number(size) : undefined,
      });

      console.log("lengthof hits array", hits.length);
      console.log(typeof(hits));

      if (!hits.length) {
        return res.json(hits); 
      }

      const ids = findID(hits);

    // }

    // pick target
    let target = null;
    if (corrId != null || procId != null) {
      const num = parseInt(procId, 10); // base 10
      let NewcorrId = null;
      if(corrId!==""){
        NewcorrId=corrId;
      }
      target = { corrId: NewcorrId, procId: num ?? null };
    } 
    console.log(target);

    const fields = getFieldsList(hits, target, "corr");
    const display = toDisplayArray(fields);

    console.log(fields)
  
    // As requested: respond with JUST the display array
    res.json(display);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: String(err?.message || err) });
  }
});
// ───────────────────────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 3100;
app.listen(PORT, () => {
  console.log(`Express listening on http://localhost:${PORT}`);
});
