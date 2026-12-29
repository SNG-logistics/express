import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ejs from 'ejs';
const template=readFileSync(new URL('../../views/users/index.ejs',import.meta.url),'utf8');
const render=role=>ejs.render(template,{
  user:{id:role==='owner'?1:2,role},branches:[],csrfToken:'csrf-test',flash:null,
  allowedRoles:role==='owner'?['staff','owner','accounting']:['staff','accounting'],
  users:[{id:1,role:'owner',username:'boss',status:'active'},{id:2,role:'admin',username:'admin',status:'active'},
    {id:3,role:'',name:'<script>bad()</script>',username:'blank',status:'inactive'}]
});
test('Owner can repair an unassigned account without enabling it or editing self',()=>{
  const html=render('owner');
  assert.match(html,/action="\/users\/3\/edit"/);
  assert.doesNotMatch(html,/action="\/users\/1\/(edit|delete)"/);
  assert.match(html,/value="inactive" selected/);
  assert.doesNotMatch(html,/<script>bad/);
  assert.equal(html.match(/<form /g).length,html.match(/name="_csrf"/g).length);
});
test('Admin has no edit controls or reset for owner or unresolved accounts',()=>{
  const html=render('admin');
  assert.doesNotMatch(html,/\/edit"|\/users\/(1|3)\/|value="owner"/);
  assert.match(html,/\/users\/2\/reset-password/);
});
