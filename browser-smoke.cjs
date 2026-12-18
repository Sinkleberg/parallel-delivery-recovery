const assert=require('node:assert/strict');
const {dirname,resolve,join,sep}=require('node:path');
const {readFileSync}=require('node:fs');
const {pathToFileURL}=require('node:url');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');

async function capture(){
  const [input,output]=process.argv.slice(2);
  if(!input||!output)throw Error('Supply index.html and an output PNG');
  const index=resolve(input);
  const expected=JSON.parse(readFileSync(join(dirname(index),'evidence/result.json'),'utf8')).full;
  const count=value=>new Intl.NumberFormat('en-US').format(value);
  const base=pathToFileURL(dirname(index)+sep).href;
  const browser=await chromium.launch({
    executablePath:process.env.CHROMIUM_EXECUTABLE||undefined,
    args:['--disable-gpu','--disable-background-networking','--renderer-process-limit=2'],
  });
  try {
    const page=await browser.newPage({viewport:{width:1344,height:805},deviceScaleFactor:2,serviceWorkers:'block'});
    const external=[],errors=[];
    await page.route('**/*',route=>{
      const url=route.request().url();
      if(url.startsWith(base))return route.continue();
      external.push(url);
      return route.abort();
    });
    page.on('pageerror',err=>errors.push(err.message));
    await page.goto(pathToFileURL(index).href,{waitUntil:'networkidle'});
    await page.getByRole('heading',{name:'Parallel delivery recovery',exact:true}).waitFor();
    assert.ok((await page.locator('#metrics').innerText()).includes(count(expected.primary.effects)));
    assert.ok((await page.locator('#metrics').innerText()).includes(count(expected.primary.attempts+expected.repeat.submitted)));
    assert.equal(await page.locator('.lane').count(),3);
    const crash=page.getByRole('button',{name:/Process stopped/});
    await crash.focus();
    await page.keyboard.press('Enter');
    assert.equal(await crash.getAttribute('aria-pressed'),'true');
    assert.match(await page.locator('#drill').innerText(),/before it could settle/);
    await page.getByRole('button',{name:'Parallel workers',exact:true}).click();
    assert.ok((await page.locator('#panel-body').innerText()).includes(count(expected.isolation.healthySettlementsWhileSlow)));
    await page.getByRole('button',{name:'Full replay',exact:true}).click();
    assert.match(await page.locator('#panel-body').innerText(),/0 additional effects/);
    await page.getByRole('button',{name:'Crash & recovery',exact:true}).click();
    await page.locator('h1').click();
    await page.screenshot({path:output,fullPage:true,animations:'disabled'});
    await page.setViewportSize({width:390,height:915});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),390);
    await page.getByRole('button',{name:/New lease acquired/}).click();
    assert.match(await page.locator('#drill').innerText(),/prior lease token/);
    assert.deepEqual(external,[]);
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify({desktop:1344,mobile:390,views:3,lanes:3,keyboardNode:true,
      unexpectedRequests:0,pageErrors:0}));
  } finally {
    await browser.close();
  }
}
capture().catch(error=>{console.error(error.message);process.exitCode=1;});
