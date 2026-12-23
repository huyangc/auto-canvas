// Invoke the previously archived official abstract exporter in memory.
// Only electrical data goes to Python, no schematic positions or artwork.
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {createInterface} from 'node:readline'
import {gunzipSync} from 'node:zlib'
import {join} from 'node:path'

const [bundle,base] = process.argv.slice(2)
const raw = readFileSync(bundle)
const sha = b=>createHash('sha256').update(b).digest('hex')
if (sha(raw) !== '2313555a9e5d3a366453a2c9ee4ac368813c53cdc2c225319699b291ae07a33e') throw Error('Wrong exporter')
const api = await import('data:text/javascript;base64,'+raw.toString('base64'))
const terminalGroups = doc => {
  const clusters = api.resolveCommittedDocumentLogicalNets(doc).groups
  return JSON.stringify(clusters.map(cluster=>doc.nets
    .filter(net=>cluster.baseNetIds.includes(net.id))
    .flatMap(net=>net.terminals.map(p=>JSON.stringify([p.instanceId,p.pinName]))).sort())
    .map(x=>JSON.stringify(x)).sort())
}
for await (const line of createInterface({input:process.stdin, crlfDelay:Infinity})) {
  const {id,digest} = JSON.parse(line)
  if (!/^[A-Za-z0-9_-]+$/.test(id)) throw Error('Bad key')
  const source = gunzipSync(readFileSync(join(base,id+'.json.gz')), {maxOutputLength:8*1024*1024})
  if(sha(source)!==digest) throw Error('Changed gallery project '+id)
  try {
    const project = api.parseProject(source.toString('utf8'))
    const doc = project.documents.find(d=>d.id===project.topDocumentId)
    const profile = api.createNetlistExportProfile('abstract')
    const before = terminalGroups(doc)
    const {edits} = api.planNetlistProcessReport(project,profile)
    let p=project
    if (edits.length) {
      const tx = api.executeProjectTransaction(project,{
        transactionId:'r3-read-only-export', projectId:project.id,
        actor:{id:'r3-local',kind:'human'},expectedStructureRevision:project.structureRevision,edits
      })
      if (!tx.ok) throw Error('conversion')
      p=tx.project
    }
    if(before!==terminalGroups(p.documents.find(d=>d.id===doc.id))) throw Error('changed connections')
    const result = api.createDesignNetlistExport(p,{format:'spice',includeIr:true})
    if(!result.file?.text) throw Error('unavailable')
    console.log(JSON.stringify({id,status:result.status,cell:doc.netlist.name,source:result.file.text}))
  } catch(e) {
    console.log(JSON.stringify({id,error:String(e).slice(0,140)}))
  }
}
