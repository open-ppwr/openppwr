// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { notAClientRoute } from '../src/client-routes.js';

async function listen(server){await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});return server.address().port;}
async function waitFor(url){for(let attempt=0;attempt<50;attempt+=1){try{const response=await fetch(url);if(response.ok)return response;}catch{}await new Promise((resolve)=>setTimeout(resolve,50));}throw new Error(`timeout waiting for ${url}`);}

test('web runtime serves SPA and streams API through the private origin',async()=>{
  let forwardedAuthorization;
  const api=http.createServer((request,response)=>{forwardedAuthorization=request.headers.authorization;response.writeHead(200,{'content-type':'application/json'});response.end('{"proxied":true}');});
  const apiPort=await listen(api);
  const reservation=http.createServer();
  const webPort=await listen(reservation);
  await new Promise((resolve)=>reservation.close(resolve));
  const child=spawn(process.execPath,['server.mjs'],{cwd:new URL('..',import.meta.url),env:{...process.env,OPENPPWR_WEB_HOST:'127.0.0.1',OPENPPWR_WEB_PORT:String(webPort),OPENPPWR_API_ORIGIN:`http://127.0.0.1:${apiPort}`},stdio:'ignore'});
  try{
    const health=await waitFor(`http://127.0.0.1:${webPort}/health`);
    // "all" is the single-host shape: no OPENPPWR_HOST_MAP is set here, so this server still serves
    // every surface, exactly as a self-hosted deployment on one domain does. The field exists so an
    // operator can prove which surface answered rather than inferring it from page content.
    assert.deepEqual(await health.json(),{status:'ok',component:'web',surface:'all'});
    const page=await fetch(`http://127.0.0.1:${webPort}/en/community`);
    assert.equal(page.status,200);
    assert.match(await page.text(),/<div id="root"><\/div>/);
    const proxied=await fetch(`http://127.0.0.1:${webPort}/v2/catalog/summary`,{headers:{authorization:'Bearer synthetic'}});
    assert.deepEqual(await proxied.json(),{proxied:true});
    assert.equal(forwardedAuthorization,'Bearer synthetic');
    const proxiedV2=await fetch(`http://127.0.0.1:${webPort}/v2/accounts`,{headers:{authorization:'Bearer synthetic-v2'}});
    assert.deepEqual(await proxiedV2.json(),{proxied:true});
    assert.equal(forwardedAuthorization,'Bearer synthetic-v2');
  }finally{
    child.kill('SIGTERM');
    await new Promise((resolve)=>child.once('exit',resolve));
    await new Promise((resolve)=>api.close(resolve));
  }
});

test('with a host map the runtime serves each hostname its own surface and refuses the rest',async()=>{
  const api=http.createServer((request,response)=>{response.writeHead(200,{'content-type':'application/json'});response.end('{"proxied":true}');});
  const apiPort=await listen(api);
  const reservation=http.createServer();
  const webPort=await listen(reservation);
  await new Promise((resolve)=>reservation.close(resolve));
  const hostMap='marketing:openppwr.eu,app:app.openppwr.eu,demo:demo.openppwr.eu,docs:docs.openppwr.eu,api:api.openppwr.eu,status:status.openppwr.eu,community:community.openppwr.eu';
  // This test's own `as()` helper simulates a different hostname per request via X-Forwarded-Host — a
  // convenience for exercising host-map routing without real DNS. Trusting that header at all is opt-in
  // and off by default, so this spawned process explicitly opts in; production does not set this.
  const child=spawn(process.execPath,['server.mjs'],{cwd:new URL('..',import.meta.url),env:{...process.env,OPENPPWR_WEB_HOST:'127.0.0.1',OPENPPWR_WEB_PORT:String(webPort),OPENPPWR_API_ORIGIN:`http://127.0.0.1:${apiPort}`,OPENPPWR_HOST_MAP:hostMap,OPENPPWR_TRUST_X_FORWARDED_HOST:'true'},stdio:'ignore'});
  const as=(hostname,path='/',options={})=>fetch(`http://127.0.0.1:${webPort}${path}`,{redirect:'manual',...options,headers:{'x-forwarded-host':hostname,...(options.headers||{})}});
  try{
    // The container's own probe addresses the loopback address, which is deliberately not in the
    // host map. Health must still answer, or declaring hostnames would make a healthy deployment
    // report itself unhealthy.
    const loopbackHealth=await waitFor(`http://127.0.0.1:${webPort}/health`);
    assert.deepEqual(await loopbackHealth.json(),{status:'ok',component:'web',surface:'unknown'});

    // Each declared hostname reports the surface that answered, so routing can be proven rather
    // than inferred from page content.
    for(const [hostname,surface] of [['openppwr.eu','marketing'],['app.openppwr.eu','app'],['docs.openppwr.eu','docs'],['status.openppwr.eu','status']]){
      assert.deepEqual(await (await as(hostname,'/health')).json(),{status:'ok',component:'web',surface});
    }

    // The API's liveness must reach the API from every surface, including hostnames that are refused the rest of the
    // API. Readiness asks the database, so without OPENPPWR_WEB_PUBLIC_READINESS this tier answers 404 itself and the
    // API is never asked (the next test turns the flag on).
    //
    // Asserted as "the API answered" rather than "not 404": an unproxied path can fall through to static serving,
    // where the single-page fallback returns 200.
    for(const hostname of ['docs.openppwr.eu','status.openppwr.eu','community.openppwr.eu','openppwr.eu','app.openppwr.eu','api.openppwr.eu']){
      assert.deepEqual(await (await as(hostname,'/health/live')).json(),{proxied:true},`/health/live on ${hostname} must reach the API`);
      for(const path of ['/health/ready','/v2/../health/ready','/health/ready?x=1']){
        const refused=await as(hostname,path);
        assert.equal(refused.status,404,`${path} on ${hostname} is public`);
        assert.equal((await refused.json()).error.code,'RESOURCE_NOT_FOUND');
      }
    }

    // A hostname the operator never declared is refused. Serving it the marketing site would make
    // every unmapped name an accidental mirror of the product.
    const unknown=await as('openppwr.eu.attacker.example','/en/pricing');
    assert.equal(unknown.status,404);
    assert.equal((await unknown.json()).error.code,'UNKNOWN_HOST');

    // The API hostname serves the API and nothing else.
    assert.equal((await as('api.openppwr.eu','/en/pricing')).status,404);
    assert.equal((await as('api.openppwr.eu','/')).status,404);
    assert.deepEqual(await (await as('api.openppwr.eu','/v2/catalog/summary')).json(),{proxied:true});
    assert.deepEqual(await (await as('api.openppwr.eu','/v2/accounts')).json(),{proxied:true});

    // Documentation, status and community never hold a credential, so they cannot reach the API.
    for(const hostname of ['docs.openppwr.eu','status.openppwr.eu','community.openppwr.eu']){
      const denied=await as(hostname,'/v2/catalog/summary');
      assert.equal(denied.status,404,`${hostname} must not proxy to the API`);
      assert.equal((await as(hostname,'/v2/accounts')).status,404,`${hostname} must not proxy /v2 to the API`);
    }
    // The application and demonstration surfaces must keep working, because their pages call the
    // API same-origin.
    for(const hostname of ['app.openppwr.eu','demo.openppwr.eu']){
      assert.deepEqual(await (await as(hostname,'/v2/catalog/summary')).json(),{proxied:true},`${hostname} must proxy to the API`);
    }

    // Cross-host redirects, and no loop back to the issuing host. The `/app` segment survives the
    // jump: dropping it landed the user on `/{locale}`, which rendered the marketing homepage.
    const redirected=await as('openppwr.eu','/pl/app');
    assert.equal(redirected.status,301);
    assert.equal(redirected.headers.get('location'),'https://app.openppwr.eu/pl/app');
    assert.equal((await as('openppwr.eu','/de/docs')).headers.get('location'),'https://docs.openppwr.eu/de');

    // Unlocalized legacy paths resolve to one canonical location instead of serving a second
    // indexable copy of the same page.
    const legacy=await as('openppwr.eu','/product');
    assert.equal(legacy.status,301);
    assert.equal(legacy.headers.get('location'),'/en/product');
    assert.equal((await as('openppwr.eu','/docs')).headers.get('location'),'https://docs.openppwr.eu/en');

    // The defect this whole change exists to close: six hostnames served one byte-identical document,
    // so the browser had nothing to distinguish them by and rendered the marketing homepage on all of
    // them. Each surface must now receive its own shell.
    const shells=new Map();
    for(const hostname of ['openppwr.eu','app.openppwr.eu','demo.openppwr.eu','docs.openppwr.eu','status.openppwr.eu','community.openppwr.eu']){
      const document=await (await as(hostname,'/pl')).text();
      const surface=/name="openppwr-runtime" content="([^"]*)"/u.exec(document)?.[1];
      assert.ok(surface,`${hostname} served a document with no surface declaration`);
      shells.set(hostname,document);
    }
    assert.equal(new Set([...shells.values()]).size,shells.size,'the surfaces are serving identical documents again');
    assert.match(shells.get('demo.openppwr.eu'),/&quot;surface&quot;:&quot;demo&quot;/u);
    assert.match(shells.get('docs.openppwr.eu'),/&quot;surface&quot;:&quot;docs&quot;/u);

    // A query string is dropped rather than forwarded across a host boundary: a credential that
    // ended up in a URL must not travel with the redirect.
    const withQuery=await as('openppwr.eu','/en/demo?token=should-not-travel');
    assert.equal(withQuery.headers.get('location'),'https://demo.openppwr.eu/en');

    // The Community product page stays on the marketing host.
    const product=await as('openppwr.eu','/pl/community');
    assert.equal(product.status,200);

    // `www` is a spelling of the apex, not a name nobody declared. It carries its path to the canonical
    // host rather than receiving the refusal above, and it is never served content of its own: a second
    // hostname answering `200` would put every page at two indexable URLs.
    const www=await as('www.openppwr.eu','/pl/pricing');
    assert.equal(www.status,301);
    assert.equal(www.headers.get('location'),'https://openppwr.eu/pl/pricing');
    assert.equal((await as('www.openppwr.eu','/')).headers.get('location'),'https://openppwr.eu/');
    // The query does not cross the boundary.
    assert.equal((await as('www.openppwr.eu','/en?token=should-not-travel')).headers.get('location'),'https://openppwr.eu/en');
    // The requested path is pasted after an authority, so no path may produce a location that points at a
    // different one — the property is asserted on the parsed location, not on the string.
    for(const path of ['//elsewhere.example/x','/%2f%2felsewhere.example','/en/../../elsewhere.example']){
      const location=(await as('www.openppwr.eu',path)).headers.get('location');
      assert.ok(location&&new URL(location).host==='openppwr.eu',`${path} produced ${location}`);
    }
    // The alias is not a second API origin, and a request that must not be silently repeated is refused
    // rather than redirected.
    assert.equal((await as('www.openppwr.eu','/v2/catalog/summary')).status,404);
    assert.equal((await as('www.openppwr.eu','/en/pricing',{method:'POST'})).status,404);
  }finally{
    child.kill('SIGTERM');
    await new Promise((resolve)=>child.once('exit',resolve));
    await new Promise((resolve)=>api.close(resolve));
  }
});

// A path that cannot be a client route must not receive the document shell.
//
// Measured against the deployment on 2026-08-29 by a penetration test: `/.env`, `/.git/config`, `/admin`
// and `/metrics` all answered `200` with the same 924 bytes, and a second run had to hash the bodies to
// establish that all four were the SPA shell and nothing had leaked. Nothing had. But a server whose
// answer to `/.git/config` is indistinguishable from a leak except by checksum is a poor thing to ship,
// and it trains every future reader of a scan report to skip the line.
test('the rule itself: dotfiles and extensions are refused, client routes are not',()=>{
  for(const path of ['.env','.git/config','.htaccess','.aws/credentials','backup.sql','index.php','app/.env']){
    assert.equal(notAClientRoute(path),true,path);
  }
  for(const path of ['','workbench','en/community','uslugi/nis2/','produkty/eudr-hub']){
    assert.equal(notAClientRoute(path),false,path);
  }
});

test('an unknown path that looks like a file or a dotfile answers 404, not the shell',async()=>{
  // Its own web root. The built bundle does not exist yet when a clean checkout runs the unit tests, so relying on
  // dist/client made this test pass only where somebody had built before.
  const webRoot=await mkdtemp(join(tmpdir(),'openppwr-web-root-'));
  await mkdir(join(webRoot,'downloads'));
  await writeFile(join(webRoot,'index.html'),'<!doctype html><html lang="en"><head><title>shell</title></head><body><div id="root"></div></body></html>');
  await writeFile(join(webRoot,'downloads','acme-import-valid.json'),'{"shipped":true}');
  const reservation=http.createServer();
  const webPort=await listen(reservation);
  await new Promise((resolve)=>reservation.close(resolve));
  const child=spawn(process.execPath,['server.mjs'],{cwd:new URL('..',import.meta.url),env:{...process.env,OPENPPWR_WEB_HOST:'127.0.0.1',OPENPPWR_WEB_PORT:String(webPort),OPENPPWR_WEB_ROOT:webRoot},stdio:'ignore'});
  try{
    await waitFor(`http://127.0.0.1:${webPort}/health`);
    for(const path of ['/.env','/.git/config','/backup.sql','/index.php']){
      const response=await fetch(`http://127.0.0.1:${webPort}${path}`);
      assert.equal(response.status,404,path);
      assert.equal((await response.json()).error.code,'RESOURCE_NOT_FOUND',path);
    }
    // The deep link into the client still works, which is the half a blunt "404 on anything unknown"
    // would have broken.
    const route=await fetch(`http://127.0.0.1:${webPort}/workbench`);
    assert.equal(route.status,200);
    assert.match(await route.text(),/<div id="root"><\/div>/);
    // And a real shipped file is still a real file.
    const sample=await fetch(`http://127.0.0.1:${webPort}/downloads/acme-import-valid.json`);
    assert.equal(sample.status,200);
    assert.deepEqual(await sample.json(),{shipped:true});
  }finally{
    child.kill();
    await rm(webRoot,{recursive:true,force:true});
  }
});

test('readiness is forwarded to the API only when the operator asks for it',async()=>{
  const seen=[];
  const api=http.createServer((request,response)=>{seen.push(request.url);response.writeHead(200,{'content-type':'application/json'});response.end('{"proxied":true}');});
  const apiPort=await listen(api);
  try{
    for(const [value,status] of [['true',200],['TRUE',200],['',404],['yes',404],['false',404]]){
      const reservation=http.createServer();
      const webPort=await listen(reservation);
      await new Promise((resolve)=>reservation.close(resolve));
      const child=spawn(process.execPath,['server.mjs'],{cwd:new URL('..',import.meta.url),env:{...process.env,OPENPPWR_WEB_HOST:'127.0.0.1',OPENPPWR_WEB_PORT:String(webPort),OPENPPWR_API_ORIGIN:`http://127.0.0.1:${apiPort}`,OPENPPWR_WEB_PUBLIC_READINESS:value},stdio:'ignore'});
      try{
        await waitFor(`http://127.0.0.1:${webPort}/health`);
        seen.length=0;
        assert.equal((await fetch(`http://127.0.0.1:${webPort}/health/ready`)).status,status,`OPENPPWR_WEB_PUBLIC_READINESS="${value}"`);
        assert.deepEqual(seen,status===200?['/health/ready']:[]);
      }finally{child.kill();}
    }
  }finally{await new Promise((resolve)=>api.close(resolve));}
});
