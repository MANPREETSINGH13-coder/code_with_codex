import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { openDatabase, seedDemo } from '../src/database.js';
import { createService } from '../src/service.js';

const script=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
function ui(data) {
  const elements=new Map();
  const document={
    querySelector(key) {
      if(!elements.has(key)) elements.set(key,{innerHTML:'',textContent:'',close(){},showModal(){}});
      return elements.get(key);
    },
    addEventListener(){}
  };
  const context=vm.createContext({document,Intl,Date,console,setTimeout,clearTimeout,
    fetch:()=>new Promise(()=>{}), inputState:data});
  vm.runInContext(script,context);
  vm.runInContext('config={pushEnabled:true}; state=inputState; render();',context);
  return {context,html:()=>document.querySelector('#app').innerHTML};
}
test('all role dashboards and navigation views render with seeded data',t=>{
  const db=openDatabase(':memory:');seedDemo(db);t.after(()=>db.close());
  const service=createService(db);
  for(const name of ['super','admin','doctor','reception','patient']) {
    const user=db.prepare('SELECT * FROM users WHERE id=?').get('demo-'+name);
    const {context,html}=ui(service.state(user));
    assert.match(html(),/CareFlow/);
    const pages=vm.runInContext('pages()',context);
    for(const page of pages) {
      vm.runInContext('nav('+JSON.stringify(page)+')',context);
      assert.ok(html().includes(page),name+': '+page);
      assert.doesNotMatch(html(),/undefined|NaN/);
    }
  }
});
test('user-supplied names are escaped in rendered content',t=>{
  const db=openDatabase(':memory:');seedDemo(db);t.after(()=>db.close());
  const user=db.prepare("SELECT * FROM users WHERE id='demo-patient'").get();
  const data=createService(db).state(user);data.user.name='<img src=x onerror=alert(1)>';
  const {html}=ui(data);
  assert.doesNotMatch(html(),/<img src=x/);
  assert.match(html(),/&lt;img/);
});
