const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const puppeteer = require(process.env.PUPPETEER_CORE_PATH || 'puppeteer-core');
const app = path.resolve(__dirname, '..');
const screenshots=path.join(require('node:os').tmpdir(),'bersihin-tests');
const tests = [];
const test = (name, fn) => tests.push({name, fn});
let browser, base;
async function fresh(options = {}) {
  const page = await browser.newPage();
  await page.setViewport({width: options.width || 390, height: 844, deviceScaleFactor: 1});
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  if(options.unsupported) await page.evaluateOnNewDocument(() => {window.showDirectoryPicker=undefined;});
  await page.goto(base);
  await page.evaluate(()=>document.fonts.ready);
  page.testErrors = errors;
  return page;
}
async function fixture(page, files = [
  ['keep.txt', 'duplicate-content'], ['sub/copy.txt', 'duplicate-content'], ['different.txt', 'different-content']
], minSize = '0') {
  await page.evaluate(async files => {
    const storage = await navigator.storage.getDirectory();
    const root = await storage.getDirectoryHandle('fixture-' + crypto.randomUUID(), {create:true});
    for (const [relative, content] of files) {
      const segments = relative.split('/');
      let parent = root;
      for (const segment of segments.slice(0,-1)) parent = await parent.getDirectoryHandle(segment,{create:true});
      const handle = await parent.getFileHandle(segments.at(-1),{create:true});
      const stream = await handle.createWritable();
      await stream.write(content);
      await stream.close();
    }
    window.__testRoot = root;
    window.showDirectoryPicker = async options => { window.__pickerOptions = options; return root; };
  }, files);
  await page.select('#minSize', minSize);
  await page.click('#btnDir');
  await page.waitForFunction(() => !document.getElementById('screenResult').hidden);
}
async function chooseFirst(page) {
  const group = await page.$('.grp');
  if (!(await group.evaluate(g => g.classList.contains('open')))) await page.click('.ghead');
  await page.click('input[data-id]:not([disabled])');
}
async function confirmDelete(page) {
  await page.click('#btnDelete');
  await page.waitForSelector('#modal.show');
  await page.click('#btnConfirm');
  await page.waitForFunction(() => !document.getElementById('screenResult').hidden && !document.getElementById('btnConfirm').disabled && !document.getElementById('modal').classList.contains('show'));
}
async function readTree(page) {
  return page.evaluate(async () => {
    const result = [];
    async function walk(dir,prefix='') {
      for await (const [name, entry] of dir.entries()) {
        if(entry.kind==='directory') await walk(entry,prefix+name+'/');
        else result.push({path:prefix+name, text:await (await entry.getFile()).text()});
      }
    }
    await walk(window.__testRoot);
    return result.sort((a,b)=>a.path.localeCompare(b.path));
  });
}

test('hidden fallback stays hidden on a supporting browser', async () => {
  const page = await fresh();
  const display = await page.$eval('#fallback', el => getComputedStyle(el).display);
  assert.equal(display, 'none', 'CSS must respect the hidden attribute');
  assert.deepEqual(page.testErrors, []);
  await page.close();
});

test('read-write folder scan deletes only the confirmed duplicate on native storage', async () => {
  const page = await fresh();
  await fixture(page);
  assert.equal(await page.evaluate(() => window.__pickerOptions.mode), 'readwrite');
  assert.equal(await page.$eval('#nGroups', el=>el.textContent), '1');
  const before = await readTree(page);
  await chooseFirst(page);
  await page.click('#btnDelete');
  await page.click('#btnCancel');
  assert.deepEqual(await readTree(page), before, 'cancel must not mutate storage');
  await confirmDelete(page);
  assert.deepEqual(await readTree(page), [
    {path:'different.txt',text:'different-content'}, {path:'keep.txt',text:'duplicate-content'}
  ]);
  assert.equal(await page.$eval('#nGroups', el=>el.textContent), '0');
  assert.deepEqual(page.testErrors, []);
  await page.close();
});

test('a failed removal remains visible and can be retried', async () => {
  const page = await fresh();
  await fixture(page);
  await page.evaluate(() => {
    window.__nativeRemove = FileSystemFileHandle.prototype.remove;
    FileSystemFileHandle.prototype.remove = async function() { throw new DOMException('Test denied removal','NotAllowedError'); };
    FileSystemDirectoryHandle.prototype.removeEntry = async function() { throw new DOMException('Test denied removal','NotAllowedError'); };
  });
  await chooseFirst(page);
  await confirmDelete(page);
  assert.equal((await readTree(page)).length, 3);
  assert.equal(await page.$eval('#nGroups', el=>el.textContent), '1', 'failed removal must not disappear from UI');
  assert.equal(await page.$eval('#nDupes', el=>el.textContent), '1');
  await page.close();
});

test('deletion works without the experimental file-handle remove method', async () => {
  const page = await fresh();
  await fixture(page);
  await page.evaluate(() => { FileSystemFileHandle.prototype.remove = undefined; });
  await chooseFirst(page);
  await confirmDelete(page);
  assert.equal((await readTree(page)).length, 2, 'use the parent directory removeEntry API');
  await page.close();
});

test('files changed after scanning are never deleted', async () => {
  for (const changed of ['sub/copy.txt','keep.txt']) {
    const page = await fresh();
    await fixture(page);
    await page.evaluate(async relative => {
      let parent=window.__testRoot;
      const parts=relative.split('/');
      for(const p of parts.slice(0,-1)) parent=await parent.getDirectoryHandle(p);
      const h=await parent.getFileHandle(parts.at(-1));
      const w=await h.createWritable(); await w.write('different-content'); await w.close();
    }, changed);
    const before=await readTree(page);
    await chooseFirst(page);
    await confirmDelete(page);
    assert.deepEqual(await readTree(page), before, 'changed keeper or target must abort deletion');
    assert.deepEqual(page.testErrors, []);
    await page.close();
  }
});

test('unsupported browsers offer an honest scan-only fallback', async () => {
  const page = await fresh({unsupported:true});
  assert.equal(await page.$eval('#fallback',el=>getComputedStyle(el).display), 'flex');
  const notice=await page.$('#capabilityNote');
  assert.ok(notice, 'explain scan-only access before choosing files');
  assert.match(await notice.evaluate(el=>el.textContent), /hanya.*pindai/i);
  await page.$eval('#filePicker', input => {
    const dt=new DataTransfer();
    dt.items.add(new File(['same'],'one.txt'));dt.items.add(new File(['same'],'two.txt'));
    input.files=dt.files;input.dispatchEvent(new Event('change',{bubbles:true}));
  });
  await page.waitForFunction(()=>!document.getElementById('screenResult').hidden);
  assert.equal(await page.$eval('#nGroups',el=>el.textContent),'1');
  assert.equal(await page.$eval('#btnDelete',el=>el.hidden),true,'read-only mode must not offer deletion');
  assert.equal(await page.$eval('#btnExport',el=>el.hidden),false);
  assert.deepEqual(page.testErrors, []);
  await page.close();
});

test('write permission denied at confirmation never removes a file', async () => {
  const page=await fresh();
  await fixture(page);
  const before=await readTree(page);
  await page.evaluate(()=>{
    FileSystemHandle.prototype.requestPermission=async()=> 'denied';
  });
  await chooseFirst(page);
  await confirmDelete(page);
  assert.deepEqual(await readTree(page),before,'permission denial must abort before removeEntry');
  assert.equal(await page.$eval('#nGroups',el=>el.textContent),'1');
  assert.match(await page.$eval('#actionStatus',el=>el.textContent),/izin/i);
  await page.close();
});

test('unreadable files are reported rather than silently called clean', async () => {
  const page=await fresh();
  await page.evaluate(()=>{
    const native=FileSystemFileHandle.prototype.getFile;
    FileSystemFileHandle.prototype.getFile=function(){
      if(this.name==='copy.txt') return Promise.reject(new DOMException('Unreadable fixture','NotReadableError'));
      return native.call(this);
    };
  });
  await fixture(page);
  assert.equal(await page.$eval('#actionStatus',el=>el.hidden),false);
  assert.match(await page.$eval('#actionStatus',el=>el.textContent),/1.*(dibaca|terbaca)/i);
  await page.close();
});

test('the user can choose which copy survives and safely remove the rest', async () => {
  const page=await fresh();
  await fixture(page,[['a.txt','same'],['sub/b.txt','same'],['sub/c.txt','same'],['unique.txt','unique']]);
  assert.equal(await page.$eval('.grp',g=>g.classList.contains('open')),true);
  assert.equal(await page.$eval('input[data-id][disabled]',c=>c.checked),false,'checked always means delete');
  const select=await page.$('select[data-keep]');
  assert.ok(select,'keeper must be a user choice');
  const value=await page.$$eval('select[data-keep] option',os=>os.find(o=>o.textContent.includes('sub/b.txt')).value);
  await select.select(value);
  await page.$$eval('input[data-id]:not([disabled])',inputs=>inputs.forEach(c=>c.click()));
  await confirmDelete(page);
  assert.deepEqual(await readTree(page),[{path:'sub/b.txt',text:'same'},{path:'unique.txt',text:'unique'}]);
  assert.deepEqual(page.testErrors,[]);
  await page.close();
});

test('zero-result scan explains why instead of silently showing 0 B', async () => {
  const page=await fresh();
  await fixture(page,[['keep.txt','only'],['sub/copy.txt','different']]);
  assert.equal(await page.$eval('#wasted',el=>el.textContent),'0 B');
  assert.equal(await page.$eval('#nFiles',el=>el.textContent),'2');
  const text=await page.$eval('#emptyResult',el=>el.textContent);
  assert.match(text,/file yang berhasil dipindai/);
  assert.match(text,/DCIM|Download/);
  assert.equal(await page.$eval('#emptyResult',el=>el.hidden),false);
  await page.close();
});

test('files skipped by the minimum size are counted and reported', async () => {
  const page=await fresh();
  await fixture(page,[['big-a.bin','x'.repeat(1048576+1)],['small-a.txt','tiny'],['small-b.txt','tiny']], '1048576');
  assert.equal(await page.$eval('#nFiles',el=>el.textContent),'3');
  assert.equal(await page.$eval('#nGroups',el=>el.textContent),'0');
  assert.match(await page.$eval('#emptyResult',el=>el.textContent),/minimum/i);
  assert.match(await page.$eval('#actionStatus',el=>el.textContent),/minimum/i);
  await page.close();
});

test('duplicate files inside two selected folders are found', async () => {
  const page=await fresh();
  await page.evaluate(async () => {
    const storage=await navigator.storage.getDirectory();
    window.__testRoot={
      async *entries(){
        for(const name of ['Foto','Download']){
          const child=await storage.getDirectoryHandle(name,{create:true});
          yield [name,child];
        }
      },
      name:'two-folders'
    };
    const foto=await storage.getDirectoryHandle('Foto',{create:true});
    const download=await storage.getDirectoryHandle('Download',{create:true});
    async function put(dir,name,content){
      const h=await dir.getFileHandle(name,{create:true});
      const w=await h.createWritable();await w.write(content);await w.close();
      return h;
    }
    const a=await put(foto,'IMG_001.jpg','same-photo');
    const b=await put(foto,'IMG_002.jpg','same-photo');
    const c=await put(download,'IMG_001.jpg','same-photo');
    window.__filesByFolder={Foto:[['IMG_001.jpg',a],['IMG_002.jpg',b]],Download:[['IMG_001.jpg',c]]};
    window.showDirectoryPicker=async()=>window.__testRoot;
  });
  await page.evaluate(() => {
    const nativeGetFileHandle=FileSystemDirectoryHandle.prototype.getFileHandle;
    FileSystemDirectoryHandle.prototype.getFileHandle=async function(name){
      const folder=window.__filesByFolder[this.name];
      const hit=folder?.find(([n])=>n===name);
      if(hit) return hit[1];
      return nativeGetFileHandle.call(this,name);
    };
  });
  await page.click('#btnDir');
  await page.waitForFunction(()=>!document.getElementById('screenResult').hidden);
  assert.equal(await page.$eval('#nFiles',el=>el.textContent),'3');
  assert.equal(await page.$eval('#nGroups',el=>el.textContent),'1');
  assert.equal(await page.$eval('#nDupes',el=>el.textContent),'2');
  assert.match(await page.$eval('#wasted',el=>el.textContent),/B/);
  await page.close();
});

test('distinct middle bytes are not mistaken for duplicates', async () => {
  const page=await fresh();
  const edge='A'.repeat(100000);
  await fixture(page,[['a.bin',edge+'first'+edge],['b.bin',edge+'other'+edge]]);
  assert.equal(await page.$eval('#nGroups',el=>el.textContent),'0');
  await page.close();
});

test('mobile and desktop layouts have no overflow or blocked checkbox', async () => {
  const page=await fresh();
  for(const width of [320,390,768,1024,1440]) {
    await page.setViewport({width,height:844,deviceScaleFactor:1});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  }
  await page.setViewport({width:390,height:844,deviceScaleFactor:1});
  await page.screenshot({path:path.join(screenshots,'pick.png')});
  await fixture(page);
  const checkbox=await page.$('input[data-id]:not([disabled])');
  await checkbox.evaluate(el=>el.scrollIntoView({block:'center'}));
  assert.ok(await checkbox.evaluate(el=>{
    const r=el.getBoundingClientRect();return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===el;
  }),'footer must not intercept checkbox taps');
  await chooseFirst(page);
  await page.screenshot({path:path.join(screenshots,'result.png')});
  for(const width of [320,390,768,1024,1440]) {
    await page.setViewport({width,height:844,deviceScaleFactor:1});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth && document.querySelector('.wrap').scrollWidth<=document.querySelector('.wrap').clientWidth), 'overflow at '+width);
  }
  assert.deepEqual(page.testErrors,[]);
  await page.close();
});

(async()=>{
  await fs.mkdir(screenshots,{recursive:true});
  const server = http.createServer(async(req,res)=>{
    try {
      const pathname = decodeURIComponent(new URL(req.url,'http://localhost').pathname);
      const file = path.resolve(app, '.' + (pathname==='/'?'/index.html':pathname));
      if(!file.startsWith(app+path.sep)) {res.writeHead(403);res.end();return;}
      const body = await fs.readFile(file);
      const type={'.html':'text/html; charset=utf-8','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.json':'application/json','.webmanifest':'application/manifest+json','.woff2':'font/woff2','.ttf':'font/ttf'}[path.extname(file)] || 'application/octet-stream';
      res.writeHead(200,{'Content-Type':type});res.end(body);
    } catch {res.writeHead(404);res.end('Not found');}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  base='http://127.0.0.1:'+server.address().port+'/';
  let failed=0;
  try {
    browser=await puppeteer.launch({executablePath:process.env.CHROME_BIN || '/usr/bin/chromium',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
    for(const {name,fn} of tests) {
      try {await fn();console.log('PASS '+name);}
      catch(e) {failed++;console.error('FAIL '+name+'\n'+e.stack);}
    }
    console.log(JSON.stringify({tests:tests.length,passed:tests.length-failed,failed}));
  } finally {await browser?.close();server.close();}
  if(failed) process.exitCode=1;
})();
