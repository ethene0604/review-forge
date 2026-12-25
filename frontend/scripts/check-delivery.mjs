// Exercise the production bundle with local API fixtures. Run npm run build first.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from '@playwright/test';
import { preview } from 'vite';

const server = await preview({preview:{host:'127.0.0.1',port:4189,strictPort:true}});
let browser;
try {
  browser = await chromium.launch({channel:'msedge',headless:true});
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  const capture = async name => {
    if (process.argv.includes('--screenshots')) {
      await page.screenshot({path:'test-results/'+name+'.png', animations:'disabled'});
    }
  };
  await page.addInitScript(()=>localStorage.setItem('token','fixture'));
  let project;
  await page.route('**/api/v1/**',async route=>{
    const req=route.request(), path=new URL(req.url()).pathname;
    let data=project;
    if(path.endsWith('/auth/me')) data={id:'test',username:'FDE'};
    else if(path.endsWith('/evaluations')) data=[];
    else if(path.endsWith('/discussions')) data={items:[],total:0};
    else if(path.endsWith('/bundle')) return route.fulfill({body:'fixture',contentType:'application/zip'});
    else if(path.endsWith('/next')){
      project={id:'next-project',previous_id:'sample',iteration:2,stage:'new',version:0,brief:req.postDataJSON(),events:[]};
      data=project;
    }
    else if(path.endsWith('/delivery')){
      if(req.method()==='POST'){
        project={id:'sample',brief:req.postDataJSON(),version:0,stage:'new',events:[]};
        data=project;
      } else data=project?[{
        id:project.id,title:project.brief.title,stage:project.stage,updated_at:new Date().toISOString(),
        iteration:project.iteration??1,pending_change:!!project.pending_change,
        progress:{total:project.work?.length??0,passed:project.work?.filter(w=>w.status==='passed').length??0,failed:0,replay_due:0}
      },
      {id:'inventory',title:'仓储库存核对',stage:'build',iteration:2,updated_at:new Date().toISOString(),
        progress:{total:5,passed:3,failed:1,replay_due:1}},
      {id:'returns',title:'售后退货分流',stage:'verify',iteration:1,updated_at:new Date().toISOString(),
        progress:{total:4,passed:4,failed:0,replay_due:0}},
      {id:'tickets',title:'工单摘要与分类',stage:'done',iteration:3,updated_at:new Date().toISOString(),
        progress:{total:6,passed:6,failed:0,replay_due:0}},
      ]:[];
    } else if(path.endsWith('/actions')){
      const {action,note,index,plan,version,source,revision,updates}=req.postDataJSON();
      assert.equal(version,project.version++);
      project.events.push({action,note,index:index??null,at:new Date().toISOString()});
      if(action==='upload') project.sources=[{...source,summary:'建表语句候选 · orders'}];
      if(action==='discover') project.interview={story:'销售查单',questions:['数据来源？']};
      if(action==='record_interview') project.interview=req.postDataJSON().interview;
      if(action==='record_plan') Object.assign(project,{answers:note,plan});
      if(action==='plan') Object.assign(project,{answers:note,plan:{goal:'查单',tasks:[{title:'接口',implementation:'查询',acceptance:'本人可查'}]}});
      if(action==='confirm') Object.assign(project,{plan,answers:note??project.answers,work:[{status:'pending'}]});
      if(action==='assist') Object.assign(project.work[0],{code:'示例代码',tests:'示例测试'});
      if(action==='edit') Object.assign(project.work[0],revision,{origin:'edit',history:[{...project.work[0],version}]});
      if(index===0 && ['pass','fail','reopen'].includes(action)) project.work[0].status=action==='pass'?'passed':'failed';
      if(action==='score'){
        const [row]=req.postDataJSON().replay.rows;
        const ok=row.expected===row.actual;
        const item=project.work[0];
        (item.scores??=[]).push({version:version+1,total:1,passed:Number(ok),failed:ok?[]:[row.id],tokens:row.tokens,p95:row.latency_ms});
        item.status=ok?'pending':'failed';
        item.needs_replay=false;
      }
      if(action==='analyze_change'){
        assert.equal(project.stage,'verify');
        project.pending_change={
          request:note,version:project.version,
          architecture:{summary:'调整权限过滤',suggestions:[{index:0,reason:'避免暴露订单号',proposal:'按销售身份过滤订单'}]},
          quality:{summary:'补充异常用例',suggestions:[{index:0,reason:'防止越权查询',proposal:'无权限时提示不可见'}]},
        };
      }
      if(action==='approve_change'){
        const [{index:i,...after}]=updates;
        const task=project.plan.tasks[i];
        const before={implementation:task.implementation,acceptance:task.acceptance};
        project.changes=[{
          version:project.version,request:project.pending_change.request,decision:'approved',
          note,at:new Date().toISOString(),updates:[{index:i,before,after}],
        }];
        delete project.pending_change;
        Object.assign(task,after);
        Object.assign(project.work[i],{status:'pending',needs_replay:true});
      }
      project.stage={upload:'new',discover:'clarify',record_interview:'clarify',record_plan:'review',plan:'review',confirm:'build',assist:'build',edit:'build',score:'build',fail:'build',pass:'verify',reopen:'build',analyze_change:project.stage,approve_change:'build',accept:'done'}[action];
    } else if(path.endsWith('/tools')) data=req.postDataJSON().name==='source_catalog'?project.sources:[{ref:'schema.sql#1',excerpt:'CREATE TABLE orders (id int)'}];
    else if(path.endsWith('/tool-runs')) data=[{at:new Date().toISOString(),version:1,count:1,name:'source_catalog'}];
    await route.fulfill({json:{code:200,data}});
  });
  const click=name=>page.getByRole('button',{name,exact:true}).click();
  await page.goto('http://127.0.0.1:4189/');
  await page.locator('nav a[href="/evaluations"]').click();
  await page.getByRole('button',{name:'创建评估'}).waitFor();
  await page.locator('nav a[href="/discussions"]').click();
  await page.getByRole('link',{name:'新建讨论'}).waitFor();
  await page.locator('nav a[href="/delivery"]').click();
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
  await page.getByRole('dialog',{name:'草案工作区'}).waitFor({state:'hidden'});
  await page.locator('pre').filter({hasText:/^修订代码$/}).waitFor();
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
  const acceptance=page.getByLabel('验收意见与迭代复盘');
  await acceptance.waitFor();
  await page.getByText('登记需求变更').click();
  await page.getByLabel('客户变更要求').fill('统一他人订单和缺失订单的提示');
  await click('分析变更影响');
  const review=page.getByRole('heading',{name:'需求变更待评审'});
  await review.waitFor();
  await page.getByRole('link',{name:/返回列表/}).click();
  await page.getByRole('link',{name:/售后退货分流/}).waitFor();
  await capture('delivery-desk');
  await page.getByRole('button',{name:/待变更评审.*1/}).click();
  await page.getByRole('link',{name:/评审需求变更/}).click();
  await review.waitFor();
  await page.reload();
  await review.waitFor();
  if (process.argv.includes('--screenshots')) {
    await page.setViewportSize({width:1440,height:1100});
    await page.getByRole('button',{name:'批准变更'}).scrollIntoViewIfNeeded();
    await capture('delivery-impact');
  }
  assert.equal(await acceptance.count(),0);
  assert.equal(await page.getByRole('button',{name:'重新打开任务'}).count(),0);
  await click('采纳实现建议');
  await click('采纳验收建议');
  assert.equal(await page.getByLabel('任务 1 新实现路径').inputValue(),'按销售身份过滤订单');
  const condition=page.getByLabel('任务 1 新验收条件');
  assert.equal(await condition.inputValue(),'无权限时提示不可见');
  const revised='本人可查，其他和缺失订单统一提示不可见';
  await condition.fill(revised);
  await page.getByLabel('决策意见').fill('客户确认统一提示');
  await click('批准变更');
  await page.getByText('实测结果评测 · 需重新评测').waitFor();
  await page.getByLabel('人工验证记录').fill('三组订单重测通过');
  assert(await page.getByRole('button',{name:'记录通过'}).isDisabled());
  assert.equal(await acceptance.count(),0);
  await replay('ok');
  await page.getByText('v13 · 1/1 通过',{exact:true}).waitFor();
  assert.equal(await acceptance.count(),0);
  await click('记录通过');
  await page.getByLabel('验收意见与迭代复盘').fill('同意');
  await click('确认交付并归档');
  await page.getByText('已确认交付 · 同意').waitFor();
  await page.reload();
  await page.setViewportSize({width:390,height:844});
  await page.getByText(revised,{exact:true}).waitFor();
  await page.getByText('变更记录 · 1').click();
  const diff=['原实现路径 · 查询','新实现路径 · 按销售身份过滤订单','原验收条件 · 只允许本人查单','新验收条件 · '+revised];
  for(const line of diff) await page.getByText(line,{exact:true}).waitFor();
  const download=page.waitForEvent('download');
  await click('导出 Markdown');
  const markdown=await download;
  assert.equal(markdown.suggestedFilename(),'delivery-v15.md');
  const content=await readFile(await markdown.path(),'utf8');
  for(const line of ['### v12 · 已批准','决策意见 · 客户确认统一提示',...diff]) assert(content.includes(line),line);
  const bundle=page.waitForEvent('download');
  await click('下载交付包 ZIP');
  assert.equal((await bundle).suggestedFilename(),'delivery-sample.zip');
  await page.getByText('规划第 2 轮迭代').click();
  await page.getByLabel('客户反馈与新目标').fill('支持查询延期原因');
  await click('开始下一轮');
  await page.getByText('第 2 轮 · 查看上一轮').waitFor();
  await page.getByText('支持查询延期原因').waitFor();
  await page.getByText('手动录入访谈').click();
  await page.getByLabel('用户故事').fill('销售需要了解延期原因');
  await page.getByLabel('访谈问题').fill('延期如何定义？\n字段在哪个表？');
  await click('保存访谈');
  await page.getByText('2. 字段在哪个表？').waitFor();
  await page.getByLabel('客户答复与范围补充').fill('履约表显示脱敏原因');
  await click('手动制定计划');
  await page.getByLabel('迭代目标').fill('展示延期原因');
  await page.getByLabel('任务名称').fill('详情页');
  await page.getByLabel('实现路径').fill('只读关联履约表');
  await page.getByLabel('验收条件').fill('仅本人订单展示原因');
  await click('保存计划并复核');
  await page.getByText('人工录入 · 需求访谈').click();
  await page.getByLabel('客户答复与范围补充').fill('履约表只显示脱敏原因代码');
  await click('确认范围并开始开发');
  await page.getByText('仅本人订单展示原因',{exact:true}).waitFor();
  assert.equal(project.answers,'履约表只显示脱敏原因代码');
  assert.deepEqual(project.events.map(e=>e.action),['record_interview','record_plan','confirm']);
  console.log('Delivery browser smoke passed');
} finally {
  await browser?.close();
  await server.close();
}
