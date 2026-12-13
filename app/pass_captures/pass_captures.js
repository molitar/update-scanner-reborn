const root = document.getElementById('results');
let record = null;
function segments(pass) {
  return Array.isArray(pass.screenshots) && pass.screenshots.length
    ? pass.screenshots : (pass.screenshot ? [{y: pass.state?.scrollY || 0, screenshot: pass.screenshot}] : []);
}
async function load() {
  const result = await browser.storage.local.get('ursLastPassCapture');
  record = result.ursLastPassCapture || null;
  root.replaceChildren();
  if (!record) { root.textContent = 'No captures yet. Enable the test checkbox and run a Dynamic or Popup scan.'; return; }
  const summary = document.createElement('pre');
  summary.textContent = JSON.stringify({url: record.url, mode: record.mode,
    status: record.status, startedAt: new Date(record.startedAt).toISOString(),
    passes: (record.passes || []).length}, null, 2);
  root.append(summary);
  // Number the passes that were captured (a scan can skip a planned pass, so
  // its own pass/expected numbers can read "4/4" after three passes).
  const passList = record.passes || [];
  for (const [passIndex, pass] of passList.entries()) {
    const block = document.createElement('section'); block.className = 'pass';
    const title = document.createElement('h2');
    title.textContent = `Pass ${passIndex + 1}/${passList.length} — ${pass.note || (pass.covered ? 'Completed' : 'Incomplete')}`;
    block.append(title);
    const metadata = document.createElement('pre');
    metadata.textContent = JSON.stringify({at:pass.at, ...(pass.state || {}),
      sampled:pass.sampled, totalPositions:pass.totalPositions,
      captureError:pass.captureError, exportError:pass.exportError}, null, 2);
    block.append(metadata);
    if (pass.captureError || pass.exportError) metadata.classList.add('error');
    const shots = segments(pass);
    if (!shots.length) {const p=document.createElement('p');p.textContent='No screenshots available for this pass.';block.append(p);}
    // URS_DIAG_FULL_STITCH_V1: stitched pieces are shown touching, as one picture of the page.
    if (shots.length && shots[0].stitched) {
      const info=document.createElement('p');info.className='meta';
      info.textContent=`Full page picture (${pass.captureMethod || 'scroll screenshots'}): ${shots.length} piece(s), page 0-${pass.stitchedTo || 0}px of ${pass.state?.height || '?'}px. Save: `;
      shots.forEach((shot,i)=>{const a=document.createElement('a');a.href=shot.screenshot;
        a.download=`URS-pass-${pass.pass}-page-${i+1}.jpg`;a.textContent=`piece ${i+1}`;info.append(a,' ');});
      const stitch=document.createElement('div');stitch.className='stitch';
      for (const [i,shot] of shots.entries()) {const img=document.createElement('img');img.src=shot.screenshot;
        img.title=`Piece ${i+1}: page ${shot.y}-${shot.y+(shot.h||0)}px`;img.alt=img.title;stitch.append(img);}
      block.append(info,stitch);root.append(block);continue;
    }
    shots.forEach((shot, i) => {
      const wrap=document.createElement('div'); wrap.className='segment';
      const label=document.createElement('p');label.className='meta';
      label.textContent=`Segment ${i+1}/${shots.length} — scroll position ${shot.y || 0}px`;
      const a=document.createElement('a');a.href=shot.screenshot;
      a.download=`URS-pass-${pass.pass}-segment-${i+1}.jpg`;
      a.textContent='Save this image';
      const img=document.createElement('img');img.src=shot.screenshot;
      img.alt=label.textContent;img.loading='lazy';
      wrap.append(label,a,img);block.append(wrap);
    });
    root.append(block);
  }
}
function downloadBlob(blob, filename) {
  const url=URL.createObjectURL(blob), a=document.createElement('a');
  a.href=url;a.download=filename;document.body.append(a);a.click();a.remove();
  setTimeout(()=>URL.revokeObjectURL(url),30000);
}
document.getElementById('refresh').addEventListener('click',()=>load().catch(e=>root.textContent=String(e)));
document.getElementById('export').addEventListener('click',()=>{
  if (!record) return;
  const clean={...record,passes:(record.passes || []).map(p=>({...p,screenshot:null,
    screenshots:segments(p).map(({y})=>({y}))}))};
  downloadBlob(new Blob([JSON.stringify(clean,null,2)],{type:'application/json'}),'URS-pass-diagnostics.json');
});
document.getElementById('html-export').addEventListener('click',()=>{
  if (!record) return;
  // Self-contained scrollable report; no need for a folder or broken downloads API.
  const content=document.documentElement.cloneNode(true);
  content.querySelectorAll('script').forEach(node=>node.remove());
  const controls=content.querySelector('#html-export')?.parentElement;
  if (controls) controls.remove();
  const results=content.querySelector('#results');
  if (results) results.replaceWith(root.cloneNode(true));
  const html='<!doctype html>\n'+content.outerHTML;
  downloadBlob(new Blob([html],{type:'text/html;charset=utf-8'}), `URS-${String(record.mode || 'Dynamic').replace(/^Automatic\s+/, '').replace(/[^A-Za-z]+/g, '-')}-Visual-Report.html`);
});
load().catch(e=>root.textContent=String(e));