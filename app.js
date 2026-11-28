
(() => {
  "use strict";
  const $ = id => document.getElementById(id);
  const els = {
    rail:$("rail"), step:$("stepLabel"), pick:$("screenPick"), scan:$("screenScan"), result:$("screenResult"),
    status:$("statusBox"), statusTitle:$("statusTitle"), statusDetail:$("statusDetail"), bar:$("bar"),
    wasted:$("wasted"), nFiles:$("nFiles"), nGroups:$("nGroups"), nDupes:$("nDupes"),
    groups:$("groups"), empty:$("emptyResult"), foot:$("foot"), deleteLabel:$("deleteLabel"),
    modal:$("modal"), modalDesc:$("modalDesc"), toast:$("toast"),
    search:$("search"), sort:$("sort"), min:$("minSize"), fallback:$("fallback")
  };

  let state = {files:[], groups:[], selected:new Set(), mode:null, handle:null, busy:false, issues:new Set()};

  const human = b => {
    if(!b) return "0 B";
    const u=["B","KB","MB","GB","TB"]; let i=0;
    while(b>=1024 && i<u.length-1){b/=1024;i++}
    return `${i===0?b:b.toFixed(b>=100?0:1)} ${u[i]}`;
  };
  const toast = m => {els.toast.textContent=m; els.toast.classList.add("show"); clearTimeout(toast.t); toast.t=setTimeout(()=>els.toast.classList.remove("show"),2600)};
  const step = n => {
    [...els.rail.children].forEach((s,i)=>s.classList.toggle("on",i<n));
    els.step.textContent=`Langkah ${n} dari 3 · ${["Pilih folder","Memindai","Pilih & hapus"][n-1]}`;
  };

  // ---- hashing (WebCrypto, chunked) ----
  function quickHash(file){
    return (async()=>{
      const h=await crypto.subtle.digest("SHA-256", await file.slice(0,65536).arrayBuffer());
      const t=await crypto.subtle.digest("SHA-256", await file.slice(Math.max(0,file.size-65536)).arrayBuffer());
      const a=new Uint8Array(h),b=new Uint8Array(t);
      return [...a.slice(0,8),...b.slice(0,8)].map(x=>x.toString(16).padStart(2,"0")).join("");
    })();
  }
  async function fullHash(file, onProgress){
    const chunks=Math.max(1,Math.ceil(file.size/(4*1024*1024)));
    const parts=new Uint8Array(chunks*32);
    for(let i=0;i<chunks;i++){
      const buf=await file.slice(i*4*1024*1024,(i+1)*4*1024*1024).arrayBuffer();
      const d=new Uint8Array(await crypto.subtle.digest("SHA-256",buf));
      parts.set(d,i*32);
      if(onProgress) onProgress(i+1,chunks);
      await new Promise(r=>setTimeout(r,0)); // kasih napas ke UI
    }
    const d=new Uint8Array(await crypto.subtle.digest("SHA-256",parts));
    return [...d].map(x=>x.toString(16).padStart(2,"0")).join("");
  }

  async function sameBytes(a,b){
    if(a.size!==b.size) return false;
    for(let start=0;start<a.size;start+=1024*1024){
      const x=new Uint8Array(await a.slice(start,start+1024*1024).arrayBuffer());
      const y=new Uint8Array(await b.slice(start,start+1024*1024).arrayBuffer());
      if(x.length!==y.length) return false;
      for(let i=0;i<x.length;i++) if(x[i]!==y[i]) return false;
    }
    return true;
  }

  // ---- choose source ----
  const supported = window.isSecureContext && typeof window.showDirectoryPicker === "function";
  els.fallback.hidden=supported;
  $("capabilityNote").textContent=supported
    ? "Akses hanya folder yang lo pilih. Beri izin baca/ubah; file tidak dihapus sebelum lo konfirmasi."
    : "Mode hanya pindai: browser ini tidak menyediakan akses hapus folder. Simpan daftar duplikat, lalu hapus lewat aplikasi File di HP. Coba buka di browser utama, bukan browser dalam Telegram.";
  if(!supported) $("btnDir").lastChild.textContent=" Pilih folder untuk dipindai";

  async function pickDirectory(){
    if(state.busy) return;
    if(!supported){ $("folderPicker").click(); return; }
    try{
      const h=await window.showDirectoryPicker({mode:"readwrite"});
      state.handle=h; state.mode="dir";
      await collectFromHandle(h);
    }catch(e){ if(e.name!=="AbortError") toast("Gagal buka folder: "+e.message) }
  }
  async function collectFromHandle(handle){
    state.busy=true; state.issues=new Set(); showScan("Membaca daftar file…","");
    const out=[]; let count=0, skippedMin=0;
    async function walk(dir,prefix){
      const entries=[];
      try { for await (const e of dir.entries()) entries.push(e); }
      catch(e){ state.issues.add((prefix||dir.name)+" (folder tidak bisa dibaca)"); return; }
      for(const [name,entry] of entries){
        if(entry.kind==="directory"){
          if(name.startsWith(".")||["node_modules","cache","_cache"].includes(name.toLowerCase())) continue;
          try { await walk(entry,prefix+name+"/"); } catch(_) { state.issues.add(prefix+name+"/"); }
        } else if(entry.kind==="file"){
          count++;
          try{
            const f=await entry.getFile();
            if(f.size===0) state.issues.add(prefix+name+" (0 B dilewati)");
            else if(f.size>=Number(els.min.value)) out.push({file:f,path:prefix+name,handle:entry,parent:dir});
            else { skippedMin++; state.issues.add(prefix+name+" (di bawah batas minimum)"); }
            if(count%300===0) showScan("Membaca daftar file…",`${count} entri ditemukan`);
          }catch(e){
            state.issues.add(prefix+name+(e?.name?` (tidak bisa dibaca: ${e.name})`:" (tidak bisa dibaca)"));
          }
        }
      }
    }
    try{ await walk(handle,""); }catch(e){ state.issues.add(handle.name+"/"); }
    state.files=out; state.busy=false;
    state.readCount=count;
    if(skippedMin>1) state.issues.add(`${skippedMin} file di bawah batas minimum. Pilih \"semua ukuran\" lalu pindai lagi bila perlu.`);
    await analyze();
  }
  function pickFiles(){ if(!state.busy) $("filePicker").click(); }
  async function useFileList(input){
    if(state.busy || !input.files.length) return;
    const min=Number(els.min.value);
    const chosen=[...input.files];
    state.files=chosen.filter(f=>f.size>0 && f.size>=min).map(f=>({file:f,path:f.webkitRelativePath||f.name}));
    state.mode="files"; state.handle=null; state.issues=new Set();
    const emptyFiles=chosen.filter(f=>f.size===0).length;
    if(!chosen.length) state.issues.add("Tidak ada file yang dipilih.");
    else if(emptyFiles) state.issues.add(`${emptyFiles} file berukuran 0 B dilewati (file kosong tidak bisa jadi bukti duplikat).`);
    if(!state.files.length && min>0) state.issues.add(`${chosen.length} file dipilih, tetapi semua di bawah batas minimum. Pilih \"semua ukuran\" lalu pindai lagi.`);
    else if(state.files.length<chosen.length-emptyFiles) state.issues.add(`${chosen.length-emptyFiles-state.files.length} file dilewati karena di bawah batas minimum.`);
    state.readCount=chosen.length;
    $("capabilityNote").textContent="Mode hanya pindai: pilihan ini tidak memberi izin hapus. Simpan daftar lalu hapus manual lewat aplikasi File di HP.";
    await analyze();
  }
  $("filePicker").onchange=e=>useFileList(e.target);
  $("folderPicker").onchange=e=>useFileList(e.target);

  function showScan(t,d){
    step(2); els.pick.hidden=true; els.result.hidden=true; els.scan.hidden=false; els.foot.classList.remove("show");
    els.statusTitle.textContent=t; els.statusDetail.textContent=d;
  }

  // ---- analyze ----
  async function analyze(){
    state.busy=true;
    els.bar.style.width="0%";
    showScan("Mengelompokkan berdasarkan ukuran…",`${state.files.length} file`);
    const bySize=new Map();
    for(const r of state.files){
      const k=r.file.size;
      if(!bySize.has(k)) bySize.set(k,[]);
      bySize.get(k).push(r);
    }
    const cands=[...bySize.values()].filter(g=>g.length>1);
    showScan("Membandingkan isi file…",`${cands.length} kandidat dari ${state.files.length} file`);
    const byQuick=new Map(); let done=0;
    for(const g of cands){
      for(const r of g){ try{ r.q=await quickHash(r.file) }catch(_){r.q=null;state.issues.add(r.path)} }
      for(const r of g){
        if(!r.q) continue;
        const k=r.file.size+":"+r.q;
        if(!byQuick.has(k)) byQuick.set(k,[]);
        byQuick.get(k).push(r);
      }
      if(++done%20===0) showScan("Membandingkan isi file…",`${done}/${cands.length} kandidat dicek`);
    }
    const groups=[]; done=0;
    const qc=[...byQuick.values()].filter(g=>g.length>1);
    const fullCount=qc.reduce((sum,g)=>sum+g.length,0);
    for(const g of qc){
      const byFull=new Map();
      for(const r of g){
        showScan("Verifikasi isi file…",`${done+1}/${fullCount} · ${r.file.name}`);
        try{ r.hash=await fullHash(r.file,(chunk,chunks)=>{els.bar.style.width=((done+chunk/chunks)/fullCount*100)+"%"}) }
        catch(_){ state.issues.add(r.path);done++;continue }
        if(!byFull.has(r.hash)) byFull.set(r.hash,[]);
        byFull.get(r.hash).push(r);
        if(++done%3===0) showScan("Verifikasi hash penuh…",`${done} file diverifikasi`);
      }
      for(const arr of byFull.values()) if(arr.length>1) groups.push(arr);
    }
    groups.sort((a,b)=>(b[0].file.size*(b.length-1))-(a[0].file.size*(a.length-1)));
    state.groups=groups; state.selected=new Set();state.busy=false;
    render();
  }

  // ---- render ----
  function render(){
    step(3); els.scan.hidden=true; els.result.hidden=false;
    const scanned=state.readCount??state.files.length;
    const wasted=state.groups.reduce((s,g)=>s+g[0].file.size*(g.length-1),0);
    const dupes=state.groups.reduce((s,g)=>s+g.length-1,0);
    els.wasted.textContent=human(wasted);
    els.nFiles.textContent=scanned;
    els.nGroups.textContent=state.groups.length;
    els.nDupes.textContent=dupes;
    els.empty.hidden=state.groups.length>0;
    els.groups.hidden=state.groups.length===0;
    if(state.issues.size){
      const list=[...state.issues].map(escapeHtml).join(", ");
      els.empty.innerHTML=`Tidak ada duplikat identik dalam ${scanned} file yang berhasil dipindai.<br><span class="empty-detail">Perlu diperiksa: ${list}</span>`;
    } else {
      els.empty.innerHTML=`Tidak ada duplikat identik dalam ${scanned} file yang berhasil dipindai. Coba folder lain yang biasanya punya salinan, misalnya DCIM atau Download.`;
    }
    $("actionStatus").hidden=!state.issues.size;
    if(state.issues.size){
      const list=[...state.issues].map(escapeHtml).join(", ");
      $("actionStatus").innerHTML=`${state.issues.size} file/folder perlu diperiksa. Hasil belum lengkap; coba folder lain atau periksa izin.<br><span class="empty-detail">${list}</span>`;
    }
    drawGroups();
    updateFoot();
  }
  function keeperOf(g){
    const chosen=g.find(r=>r.kept);
    if(chosen) return chosen;
    // Default suggestion only; the user can choose another surviving copy.
    return g.reduce((a,b)=>b.path.length<a.path.length?b:a,g[0]);
  }
  function escapeHtml(s){const d=document.createElement("div");d.textContent=s;return d.innerHTML}
  function drawGroups(){
    const q=els.search.value.toLowerCase().trim(), sort=els.sort.value;
    let gs=state.groups.map(g=>({g,k:keeperOf(g)}));
    if(q) gs=gs.filter(({g})=>g.some(r=>r.path.toLowerCase().includes(q)));
    gs.sort((a,b)=> sort==="count" ? b.g.length-a.g.length : b.g[0].file.size*(b.g.length-1)-a.g[0].file.size*(a.g.length-1));
    els.groups.innerHTML=gs.map(({g,k},i)=>{
      const rows=g.map(r=>{
        const isK=r===k, idx=state.files.indexOf(r), id=isK?"-1":String(idx);
        const checked=state.selected.has(r);
        return `<label class="row ${checked?"dup":""}" ${isK?'title="File ini dipertahankan"':''}>
          <input type="checkbox" data-id="${id}" ${isK?"disabled":""} ${checked?"checked":""}>
          <div class="info"><div class="name">${escapeHtml(r.file.name)}</div><div class="path">${escapeHtml(r.path)} · ${human(r.file.size)}</div>${r.error?`<div class="row-error">${escapeHtml(r.error)}</div>`:""}</div>
          <span class="tag ${isK?"keep":"del"}">${isK?"SIMPAN":"DOBEL"}</span>
        </label>`;
      }).join("");
      const keeperOptions=g.map(r=>`<option value="${state.files.indexOf(r)}" ${r===k?"selected":""}>${escapeHtml(r.path)}</option>`).join("");
      return `<div class="grp ${i===0?"open":""}" data-i="${i}">
        <button class="ghead" aria-expanded="${i===0}">
          <svg class="i chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="m9 6 6 6-6 6"/></svg>
          <span class="n">${g.length} file identik</span>
          <span class="meta num">${human(g[0].file.size)} × ${g.length}</span>
        </button><div class="files">
          <label class="keeper-label">Salinan yang disimpan
            <select data-keep aria-label="Salinan yang disimpan">${keeperOptions}</select>
          </label>${rows}</div>
      </div>`;
    }).join("");
    els.groups._gs=gs;
  }
  function updateFoot(){
    const n=state.selected.size;
    els.deleteLabel.textContent=`Hapus ${n} file${n?" ("+human([...state.selected].reduce((s,r)=>s+r.file.size,0))+")":""}`;
    const writable=state.mode==="dir";
    $("btnDelete").hidden=!writable;
    $("btnDelete").disabled=!n || state.busy;
    els.foot.classList.toggle("show",writable && state.groups.length>0);
    $("selectionHint").textContent=writable
      ? "Centang salinan yang mau dihapus. File bertanda SIMPAN tidak akan dihapus."
      : "Mode hanya pindai. Gunakan Simpan daftar sebagai panduan hapus di aplikasi File.";
  }
  els.groups.addEventListener("click",e=>{
    const h=e.target.closest(".ghead"); if(!h) return;
    const g=h.parentElement, open=g.classList.toggle("open");
    h.setAttribute("aria-expanded",String(open));
  });
  els.groups.addEventListener("change",e=>{
    if(state.busy) return;
    if(e.target.matches("select[data-keep]")){
      const chosen=state.files[Number(e.target.value)];
      const group=state.groups.find(g=>g.includes(chosen));
      if(!group) return;
      group.forEach(r=>{r.kept=r===chosen});
      state.selected.delete(chosen);
      drawGroups();updateFoot();return;
    }
    const inp=e.target.closest("input[data-id]"); if(!inp||inp.dataset.id==="-1") return;
    const r=state.files[Number(inp.dataset.id)]; if(!r) return;
    if(inp.checked) state.selected.add(r); else state.selected.delete(r);
    inp.closest(".row").classList.toggle("dup",inp.checked);
    updateFoot();
  });
  els.search.addEventListener("input",drawGroups);
  els.sort.addEventListener("change",drawGroups);

  // ---- delete ----
  $("btnDelete").onclick=()=>{
    if(!state.selected.size || state.busy || state.mode!=="dir") return;
    els.modalDesc.textContent=`${state.selected.size} file akan dihapus permanen (${human([...state.selected].reduce((s,r)=>s+r.file.size,0))}).`;
    els.modal.classList.add("show");
  };
  $("btnCancel").onclick=()=>els.modal.classList.remove("show");
  els.modal.addEventListener("click",e=>{if(e.target===els.modal)els.modal.classList.remove("show")});
  $("btnConfirm").onclick=async()=>{
    if(state.busy || state.mode!=="dir" || !state.selected.size) return;
    state.busy=true;
    $("btnConfirm").disabled=true;
    const targets=[...state.selected];
    els.modal.classList.remove("show");
    try {
    if(state.handle?.requestPermission && await state.handle.requestPermission({mode:"readwrite"})!=="granted")
      throw new Error("Izin ubah folder ditolak. Tidak ada file yang dihapus.");
    showScan("Menghapus file…",`0/${targets.length}`);
    els.bar.style.width="0%";
    let ok=0, failed=0;
    const gone=new Set();
    for(let i=0;i<targets.length;i++){
      const r=targets[i];
      try{
        const group=state.groups.find(g=>g.includes(r));
        const keeper=group && keeperOf(group);
        if(state.mode!=="dir" || !r.parent || !r.handle || !keeper?.handle || r===keeper)
          throw new Error("File yang disimpan tidak boleh dihapus.");
        const current=await r.handle.getFile(), saved=await keeper.handle.getFile();
        if(current.size!==r.file.size || saved.size!==keeper.file.size ||
           await fullHash(current)!==r.hash || await fullHash(saved)!==keeper.hash)
          throw new Error("Isi file berubah sejak dipindai. Pindai ulang dulu.");
        if(!await sameBytes(current,saved)) throw new Error("Isi kedua file tidak identik.");
        const latest=await r.handle.getFile(), latestKeeper=await keeper.handle.getFile();
        if(latest.size!==current.size || latest.lastModified!==current.lastModified ||
           latestKeeper.size!==saved.size || latestKeeper.lastModified!==saved.lastModified)
          throw new Error("File sedang berubah. Pindai ulang dulu.");
        await r.parent.removeEntry(r.file.name);
        // Read back the precise entry before claiming it disappeared.
        try { await r.parent.getFileHandle(r.file.name); throw new Error("Penghapusan belum terkonfirmasi."); }
        catch(check) { if(check.name!=="NotFoundError") throw check; }
        gone.add(r); ok++;
      }catch(err){ failed++; r.error=err.message; }
      els.statusDetail.textContent=`${i+1}/${targets.length} · ${ok} terhapus`;
      els.bar.style.width=((i+1)/targets.length*100)+"%";
      await new Promise(res=>setTimeout(res,0));
    }
    // Only confirmed removals leave the results; failures stay retryable.
    state.files=state.files.filter(r=>!gone.has(r));
    state.selected.clear();
    state.groups=state.groups.map(g=>g.filter(r=>!gone.has(r))).filter(g=>g.length>1);
    step(3); els.scan.hidden=true; els.result.hidden=false;
    render();
    const message=`${ok} file terhapus${failed?`; ${failed} dilewati. ${targets.find(r=>r.error)?.error||"Cek izin folder."}`:""}`;
    $("actionStatus").textContent=message;
    $("actionStatus").hidden=false;
    toast(`${ok} file terhapus${failed?`, ${failed} dilewati`:""}`);
    } catch(err) {
      $("actionStatus").textContent=err.message;
      $("actionStatus").hidden=false;
      els.scan.hidden=true;els.result.hidden=false;
    } finally {
      state.busy=false;
      $("btnConfirm").disabled=false;
      updateFoot();
    }
  };

  $("btnExport").onclick=()=>{
    const payload={format:"bersihin-v1",scope:state.handle?.name||"file pilihan",scanOnly:state.mode!=="dir",unreadable:[...state.issues],
      groups:state.groups.map(g=>({size:g[0].file.size,keep:keeperOf(g).path,
        duplicates:g.filter(r=>r!==keeperOf(g)).map(r=>r.path)}))};
    const url=URL.createObjectURL(new Blob([JSON.stringify(payload,null,2)],{type:"application/json"}));
    const a=document.createElement("a"); a.href=url;a.download="bersihin-duplikat.json";a.click();
    setTimeout(()=>URL.revokeObjectURL(url),5000);
  };
  $("btnReset").onclick=()=>location.reload();
  $("btnDir").onclick=pickDirectory;
  $("btnFiles").onclick=pickFiles;

})();
