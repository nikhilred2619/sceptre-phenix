const { chromium } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const zlib = require('node:zlib');
const { execFileSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const base = 'http://127.0.0.1:3000';
const api = base + '/api/v1/experiments/vnc-demo/vms';
const out = process.env.VNC_EVIDENCE;
fs.mkdirSync(out, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function call(vm, path, method = 'GET', data, token = process.env.ADMIN_TOKEN, status = 200) {
  const res = await fetch(api + '/' + vm + '/vnc/' + path, {
    method, headers: { 'X-Phenix-Auth-Token': 'Bearer ' + token, 'Content-Type': 'application/json' },
    ...(data === undefined ? {} : { body: JSON.stringify(data) })
  });
  const buf = Buffer.from(await res.arrayBuffer());
  assert.equal(res.status, status, method + ' ' + vm + '/' + path + ': ' + buf.toString().slice(0,500));
  console.log(method, vm, path, res.status);
  return buf;
}
const json = b => JSON.parse(b.toString());
const nonce = 'phenix-vnc-' + randomBytes(8).toString('hex');
const proof = '/tmp/' + nonce + '.txt';
function mm(...args) {
  return execFileSync('docker', ['exec','phenix','phenix','mm','namespace','vnc-demo',...args], {encoding:'utf8',timeout:20000});
}
async function guestProof(vm) {
  const prefix = 'vnc-proof-' + vm + '-' + randomBytes(4).toString('hex');
  mm('cc','filter','name='+vm);
  mm('cc','prefix',prefix);
  mm('cc','exec','ls','-1',proof);
  try {
    for(let i=0;i<30;i++) {
      let response = '';
      try { response = mm('cc','response',prefix); } catch {}
      if(response.split(/\r?\n/).some(line=>line.trim()===proof || line.trim().endsWith('| '+proof))) {
        // ls is the only CC command: the uniquely named marker was created through VNC.
        fs.writeFileSync(out+'/'+vm+'-guest-proof.txt',response);
        console.log('Verified guest marker via read-only cat on',vm);
        return;
      }
      if (response) fs.writeFileSync(out+'/'+vm+'-last-cc-response.txt',response);
      await sleep(2000);
    }
    throw new Error('Guest marker not verified on '+vm);
  } finally {
    mm('clear','cc','filter');
    mm('clear','cc','prefix');
  }
}
async function connected(page,vm) {
  await page.goto(base+'/vnc?vm=vnc-demo/'+vm);
  const c=page.getByRole('application',{name:'Console of VM '+vm+' in experiment vnc-demo'}).locator('canvas');
  await c.waitFor({timeout:60000});
  await page.getByRole('button',{name:/Connected/}).first().waitFor({timeout:60000});
  return c;
}
async function guestLogin(page,vm) {
  const c=await connected(page,vm);
  await c.click();
  await page.keyboard.press('Shift');
  await sleep(10000);
  await page.keyboard.type('root',{delay:180});
  await page.keyboard.press('Enter');
  await sleep(2500);
  await page.keyboard.press('Enter');
  await sleep(2500);
  await page.screenshot({path:out+'/login-'+vm+'.png'});
  return c;
}
(async () => {
  const browser = await chromium.launch({headless:true});
  try {
    const page = await browser.newPage({viewport:{width:1440,height:1000}});
    await page.goto(base+'/signin');
    await page.locator('.signin-form input[type="text"]').fill('vnc-test-admin');
    await page.locator('.signin-form input[type="password"]').fill(process.env.ADMIN_PASS);
    await page.getByRole('button',{name:'Submit'}).click();
    await page.waitForURL('**/experiments', {timeout:30000});
    for (const vm of ['rec-src','rec-dst']) {
      let row;
      for(let i=0;i<30;i++) {
        const res = await fetch(api+'/'+vm, {headers:{'X-Phenix-Auth-Token':'Bearer '+process.env.ADMIN_TOKEN}});
        if(res.ok) { row=await res.json(); if(row.state==='RUNNING') break; }
        await sleep(2000);
      }
      assert.equal(row?.state,'RUNNING',vm+' must be RUNNING');
      console.log(vm, row.state);
    }
    await page.goto(base+'/experiment/vnc-demo');
    await page.getByText('rec-src',{exact:true}).first().waitFor({timeout:30000});
    await page.getByText('rec-dst',{exact:true}).first().waitFor({timeout:30000});
    await page.screenshot({path:out+'/01-experiment-running.png'});
    await page.goto(base+'/vnc?vm=vnc-demo/rec-src');
    const canvas=page.getByRole('application',{name:'Console of VM rec-src in experiment vnc-demo'}).locator('canvas');
    await canvas.waitFor({timeout:60000});
    await page.getByRole('button',{name:/Connected/}).first().waitFor({timeout:60000});
    // A connected VNC transport is not proof that the guest display is ready.
    // Wake the console and wait for a visible boot/login screen, not a black frame.
    await canvas.click();
    await page.keyboard.press('Shift');
    let ready = false;
    for (let i = 0; i < 36; i++) {
      ready = await canvas.evaluate(c => {
        const ctx = c.getContext('2d');
        if (!ctx || !c.width || !c.height) return false;
        const pixels = ctx.getImageData(0,0,c.width,c.height).data;
        let lit = 0;
        for (let p=0;p<pixels.length;p+=16) {
          if (pixels[p]+pixels[p+1]+pixels[p+2] > 90) lit++;
          if(lit>30) return true;
        }
        return false;
      });
      if (ready) break;
      if (i % 6 === 0) await page.keyboard.press('Shift');
      await sleep(5000);
    }
    await page.screenshot({path:out+'/02-console.png'});
    assert.ok(ready, 'Guest console stayed black for 180 seconds; inspect VM boot diagnostics');
    // Log into both isolated test guests before recording any input.
    await guestLogin(page,'rec-dst');
    await guestLogin(page,'rec-src');
    await page.screenshot({path:out+'/02-guest-shell.png'});
    const kb=json(await call('rec-src','recordings','POST',{type:'kb'},process.env.ADMIN_TOKEN,201));
    await call('rec-src','recordings','POST',{type:'kb'},process.env.ADMIN_TOKEN,409);
    await call('rec-src','recordings/'+kb.id,'GET',undefined,process.env.ADMIN_TOKEN,409);
    await canvas.click();
    await page.keyboard.type('touch '+proof,{delay:80});
    await page.keyboard.press('Enter');
    await sleep(1000);
    await page.keyboard.type('ls '+proof,{delay:80});
    await page.keyboard.press('Enter');
    await sleep(1000);
    await page.screenshot({path:out+'/03-recording-keyboard.png'});
    await call('rec-src','recordings?type=kb','DELETE');
    const events=await call('rec-src','recordings/'+kb.id);
    assert.match(events.toString(),/KeyEvent/);
    fs.writeFileSync(out+'/keyboard.kb',events);
    await guestProof('rec-src');
    await connected(page,'rec-dst');
    await call('rec-dst','playback','POST',{recording:kb.id,vm:'rec-src'},process.env.ADMIN_TOKEN,204);
    await sleep(15000);
    await page.screenshot({path:out+'/06-playback-target.png'});
    await guestProof('rec-dst');
    await page.goto(base+'/vnc?vm=vnc-demo/rec-src');
    await page.getByRole('button',{name:/Connected/}).first().waitFor({timeout:60000});
    const fb=json(await call('rec-src','recordings','POST',{type:'fb'},process.env.ADMIN_TOKEN,201));
    await canvas.click();
    await page.keyboard.type('echo screen-playback-'+nonce,{delay:100});
    await page.keyboard.press('Enter');
    await sleep(10000);
    await call('rec-src','recordings?type=fb','DELETE');
    const frame=await call('rec-src','recordings/'+fb.id);
    assert.ok(zlib.gunzipSync(frame).length>0);
    fs.writeFileSync(out+'/screen.fb',frame);
    await page.reload();
    await page.getByRole('button',{name:/Connected/}).first().waitFor({timeout:60000});
    await page.getByRole('button',{name:'Recordings',exact:true}).click();
    await page.getByRole('button',{name:/View the recording of/}).first().click();
    const player=page.locator('.vnc-recording-player');
    await player.waitFor({timeout:30000});
    const screen=player.locator('canvas');
    let rendered=false;
    for(let i=0;i<60;i++) {
      const error=player.locator('.vnc-recording-player-error');
      if(await error.isVisible()) throw new Error('Framebuffer player: '+await error.innerText());
      rendered=await screen.evaluate(c=>{
        if(!c.width||!c.height) return false;
        const p=c.getContext('2d').getImageData(0,0,c.width,c.height).data;
        for(let i=0;i<p.length;i+=16) if(p[i]+p[i+1]+p[i+2]>90) return true;
        return false;
      });
      if(rendered) break;
      await sleep(500);
    }
    assert.ok(rendered,'Framebuffer viewer never rendered visible pixels');
    await page.screenshot({path:out+'/08-framebuffer-viewer.png'});
    await player.locator('.vnc-recording-player-clock').filter({hasText:'(end)'}).waitFor({timeout:60000});
    await page.screenshot({path:out+'/08-framebuffer-viewer-end.png'});
    await player.getByRole('button',{name:'Restart',exact:true}).click();
    await player.getByRole('button',{name:'Close',exact:true}).click();
    await call('rec-src','recordings','GET',undefined,process.env.VIEWER_TOKEN);
    await call('rec-src','recordings/'+kb.id,'GET',undefined,process.env.VIEWER_TOKEN);
    await call('rec-src','recordings','POST',{type:'kb'},process.env.VIEWER_TOKEN,403);
    await call('rec-src','recordings','DELETE',undefined,process.env.VIEWER_TOKEN,403);
    await call('rec-dst','playback','POST',{recording:kb.id,vm:'rec-src'},process.env.VIEWER_TOKEN,403);
    console.log('Live checks passed: guest proof marker verified independently on both VMs and framebuffer rendered in browser.');
  } finally { await browser.close(); }
})().catch(e=>{ console.error(e.message); process.exitCode=1; });
