// Exercise the production bundle with local API fixtures. Run npm run build first.
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { preview } from 'vite';

const server = await preview({preview:{host:'127.0.0.1',port:4189,strictPort:true}});
let browser;
try {
  browser = await chromium.launch({channel:'msedge',headless:true});
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  await page.addInitScript(()=>localStorage.setItem('token','fixture'));
  let project;
  await page.route('**/api/v1/**',async route=>{
    const req=route.request(), path=new URL(req.url()).pathname;
    let data=project;
    if(path.endsWith('/auth/me')) data={id:'test',username:'FDE'};
    else if(path.endsWith('/bundle')) return route.fulfill({body:'fixture',contentType:'application/zip'});
    else if(path.endsWith('/next')){
      project={id:'next-project',previous_id:'sample',iteration:2,stage:'new',version:0,brief:req.postDataJSON(),events:[]};
      data=project;
    }
    else if(path.endsWith('/delivery')){
      if(req.method()==='POST'){
        project={id:'sample',brief:req.postDataJSON(),version:0,stage:'new',events:[]};
        data=project;
      } else data=[];
    } else if(path.endsWith('/actions')){
      const {action,note,index,plan,version,source,revision}=req.postDataJSON();
      assert.equal(version,project.version++);
      project.events.push({action,note,index:index??null,at:new Date().toISOString()});
      if(action==='upload') project.sources=[{...source,summary:'建表语句候选 · orders'}];
      if(action==='discover') project.interview={story:'销售查单',questions:['数据来源？']};
      if(action==='plan') Object.assign(project,{answers:note,plan:{goal:'查单',tasks:[{title:'接口',implementation:'查询',acceptance:'本人可查'}]}});
      if(action==='confirm') Object.assign(project,{plan,work:[{status:'pending'}]});
      if(action==='assist') Object.assign(project.work[0],{code:'示例代码',tests:'示例测试'});
      if(action==='edit') Object.assign(project.work[0],revision,{origin:'edit',history:[{...project.work[0],version}]});
      if(index===0 && ['pass','fail','reopen'].includes(action)) project.work[0].status=action==='pass'?'passed':'failed';
      if(action==='score'){
        const [row]=req.postDataJSON().replay.rows;
        const ok=row.expected===row.actual;
        project.work[0].scores=[{version:version+1,total:1,passed:Number(ok),failed:ok?[]:[row.id],tokens:row.tokens,p95:row.latency_ms}];
      }
      project.stage={upload:'new',discover:'clarify',plan:'review',confirm:'build',assist:'build',edit:'build',score:'build',fail:'build',pass:'verify',reopen:'build',accept:'done'}[action];
    } else if(path.endsWith('/tools')) data=req.postDataJSON().name==='source_catalog'?project.sources:[{ref:'schema.sql#1',excerpt:'CREATE TABLE orders (id int)'}];
    else if(path.endsWith('/tool-runs')) data=[{at:new Date().toISOString(),version:1,count:1,name:'source_catalog'}];
    await route.fulfill({json:{code:200,data}});
  });
  const click=name=>page.getByRole('button',{name,exact:true}).click();
  await page.goto('http://127.0.0.1:4189/');
  for(const label of ['填入订单示例','创建项目']) await click(label);
  await page.getByLabel('导入项目资料').setInputFiles({name:'schema.sql',mimeType:'text/plain',buffer:Buffer.from('CREATE TABLE orders (id int)')});
  await page.getByLabel('检索资料').fill('orders');
  await click('检索');
  await page.getByText('schema.sql#1',{exact:true}).waitFor();
  await page.getByText('只读工具与调用记录').click();
  await click('资料目录');
  await page.getByText('资料目录 · 1 条 · v1').waitFor();
  await click('生成澄清问题');
  await page.getByLabel('客户答复与范围补充').fill('样例数据');
  await click('生成迭代计划');
  await page.getByLabel('验收条件').fill('只允许本人查单');
  await click('确认范围并开始开发');
  await click('生成代码与测试草案');
  await page.getByText('示例代码').waitFor();
  await click('编辑与对比草案');
  await page.locator('.modified .view-lines').first().click({position:{x:12,y:8}});
  await page.keyboard.press('Control+a');
  await page.keyboard.insertText('修订代码');
  await click('保存两份草案');
  await page.getByText('修订代码',{exact:true}).waitFor();
  await click('编辑与对比草案');
  await page.getByLabel('比较版本').selectOption('0');
  await page.locator('.original .view-lines').getByText('示例代码').first().waitFor();
  await click('关闭');
  await page.getByLabel('人工验证记录').fill('失败样例');
  await click('记录失败');
  await page.getByText('待修复').waitFor();
  await page.getByText('实测结果评测').click();
  const replay=actual=>page.getByLabel('导入实测结果').setInputFiles({name:'results.jsonl',mimeType:'text/plain',buffer:Buffer.from(JSON.stringify({id:'order',expected:'ok',actual,latency_ms:200,tokens:31}))});
  await replay('error');
  await page.getByText('失败样例 · order').waitFor();
  await page.getByLabel('人工验证记录').fill('重新验证');
  assert(await page.getByRole('button',{name:'记录通过'}).isDisabled());
  await replay('ok');
  await page.getByText(/1\/1 通过/).waitFor();
  await click('记录通过');
  await page.getByLabel('验收意见与迭代复盘').fill('同意');
  await click('确认交付并归档');
  await page.getByText('已确认交付 · 同意').waitFor();
  await page.reload();
  await page.setViewportSize({width:390,height:844});
  await page.getByText('只允许本人查单').waitFor();
  const download=page.waitForEvent('download');
  await click('导出 Markdown');
  assert.equal((await download).suggestedFilename(),'delivery-v11.md');
  const bundle=page.waitForEvent('download');
  await click('下载交付包 ZIP');
  assert.equal((await bundle).suggestedFilename(),'delivery-sample.zip');
  await page.getByText('规划第 2 轮迭代').click();
  await page.getByLabel('客户反馈与新目标').fill('支持查询延期原因');
  await click('开始下一轮');
  await page.getByText('第 2 轮 · 查看上一轮').waitFor();
  await page.getByText('支持查询延期原因').waitFor();
  console.log('Delivery browser smoke passed');
} finally {
  await browser?.close();
  await server.close();
}
