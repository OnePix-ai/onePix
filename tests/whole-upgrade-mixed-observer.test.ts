import {execFileSync}from"node:child_process";
import {resolve}from"node:path";
import {expect,it}from"vitest";
import {freshOutputRoot}from"./support/invocation-output.js";

it("binds only the exact fresh mixed03/04/05/06/07/08 observations and preserves ordinary/explicit scopes",()=>{
 const cwd=freshOutputRoot("mixed-observer-scope"),module=resolve("tests/e2e/fixtures/product-entry-observer.cjs");
 const program=String.raw`
 const{observerConfigFor}=require(process.argv[1]),fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');process.chdir(process.argv[2]);
 const now=Date.now(),option={scenario_started_at:now-2500,deadline_at:now-2500+1330000};let failed=0,passed=0;
 function clear(){delete process.env.ONEPIX_PRODUCT_ENTRY_OBSERVER;delete process.env.ONEPIX_QUALITY_OBSERVER_CONFIG;}
 function check(name,fn){clear();try{fn();passed++;console.log('PASS '+name);}catch(e){failed++;console.log('FAIL '+name+': '+e.message);}}
 const log=name=>path.resolve('test-results/playwright',name,'case/model.jsonl');
 check('exact original clock',()=>{const c=observerConfigFor(log('whole-upgrade-fresh-mixed-03'),option),v=JSON.parse(fs.readFileSync(c.config));assert.equal(v.deadline_at,option.deadline_at);assert.deepEqual(v.limits,{native:10000,render:128,controlled:256,bytes:128*1024*1024});});
 check('exact successor04 original clock',()=>{const c=observerConfigFor(log('whole-upgrade-fresh-mixed-04'),option),v=JSON.parse(fs.readFileSync(c.config));assert.equal(v.deadline_at,option.deadline_at);assert.deepEqual(v.original_scenario_clock,option);});
 check('exact successor05 original clock',()=>{const c=observerConfigFor(log('whole-upgrade-fresh-mixed-05'),option),v=JSON.parse(fs.readFileSync(c.config));assert.equal(v.deadline_at,option.deadline_at);assert.deepEqual(v.original_scenario_clock,option);});
 check('exact successor06 original clock',()=>{const c=observerConfigFor(log('whole-upgrade-fresh-mixed-06'),option),v=JSON.parse(fs.readFileSync(c.config));assert.equal(v.deadline_at,option.deadline_at);assert.deepEqual(v.original_scenario_clock,option);});
 check('exact successor07 original clock',()=>{const c=observerConfigFor(log('whole-upgrade-fresh-mixed-07'),option),v=JSON.parse(fs.readFileSync(c.config));assert.equal(v.deadline_at,option.deadline_at);assert.deepEqual(v.original_scenario_clock,option);});
 check('exact successor08 snapshot with same original clock',()=>{const c=observerConfigFor(log('whole-upgrade-fresh-mixed-08'),option),v=JSON.parse(fs.readFileSync(c.config));assert.equal(v.deadline_at,option.deadline_at);assert.deepEqual(v.original_scenario_clock,option);assert.deepEqual(v.install_executable_snapshot,{scope:'fresh-mixed-one-minute-08',paths:['ffmpeg','ffprobe'].map(file=>path.join(process.cwd(),'.cache/ffmpeg',process.platform+'-'+process.arch,file))});});
 check('next unauthorized09 refused',()=>assert.throws(()=>observerConfigFor(log('whole-upgrade-fresh-mixed-09'),option)));
 check('wrong original refused',()=>assert.throws(()=>observerConfigFor(log('whole-upgrade-fresh-mixed-02'),option)));
 check('historical scope refused',()=>assert.throws(()=>observerConfigFor(path.resolve('.superpowers/historical/model.jsonl'),option)));
 check('out of bound or reset deadline refused',()=>{assert.throws(()=>observerConfigFor(log('whole-upgrade-fresh-mixed-03'),{...option,deadline_at:option.deadline_at+1}));assert.throws(()=>observerConfigFor(log('whole-upgrade-fresh-mixed-03'),{...option,scenario_started_at:Date.now()+1000}));});
 check('alias refused',()=>{const base=path.resolve('test-results/playwright'),target=path.resolve('owned-real');fs.mkdirSync(target,{recursive:true});fs.mkdirSync(base,{recursive:true});fs.symlinkSync(target,path.join(base,'whole-upgrade-fresh-mixed-03-alias'));assert.throws(()=>observerConfigFor(log('whole-upgrade-fresh-mixed-03-alias'),option));});
 check('canonical alias refused',()=>{const base=path.resolve('test-results/playwright/whole-upgrade-fresh-mixed-03'),target=path.resolve('owned-case');fs.mkdirSync(target,{recursive:true});fs.mkdirSync(base,{recursive:true});fs.symlinkSync(target,path.join(base,'alias'));assert.throws(()=>observerConfigFor(path.join(base,'alias/model.jsonl'),option));});
 check('ordinary default remains portable900',()=>{const c=observerConfigFor(log('invocation-current-default')),v=JSON.parse(fs.readFileSync(c.config));assert.ok(v.deadline_at>=Date.now()+909000&&v.deadline_at<=Date.now()+911000);});
 check('explicit config never renewed or mutated',()=>{const c=observerConfigFor(log('whole-upgrade-fresh-mixed-03'),option),before=fs.readFileSync(c.config);assert.deepEqual(observerConfigFor(log('wrong-later-child'),{...option,deadline_at:option.deadline_at+60000}),c);assert.ok(before.equals(fs.readFileSync(c.config)));});
 console.log(JSON.stringify({passed,failed,scope:'Actual configuration boundary only; no original fixture/kernel/provider/media effects'}));process.exitCode=failed?1:0;`;
 const stdout=execFileSync(process.execPath,["-e",program,module,cwd],{encoding:"utf8",timeout:10000,maxBuffer:65536});
 expect(stdout).toContain('"passed":14,"failed":0');
});
