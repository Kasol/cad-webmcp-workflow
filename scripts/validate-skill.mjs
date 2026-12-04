import assert from 'node:assert/strict';
import {readFile,stat} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

// Checks this repository's deliberately small metadata format; not a general YAML parser.
const root=fileURLToPath(new URL('../',import.meta.url));
const read=name=>readFile(path.join(root,name),'utf8');
const skill=await read('SKILL.md'),front=skill.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
assert.ok(front,'Missing frontmatter');
const metadata={};
for(const line of front[1].split(/\r?\n/)){
 const match=line.match(/^([a-z][a-z_-]*): (.+)$/);assert.ok(match,'Unsupported metadata line');
 assert.ok(!Object.hasOwn(metadata,match[1]),'Duplicate metadata field');
 assert.ok(!/[\[\]{}#]|:\s/.test(match[2]),'Metadata uses unsupported YAML syntax');
 metadata[match[1]]=match[2];
}
assert.deepEqual(Object.keys(metadata).sort(),['description','name']);
assert.equal(metadata.name,'cad-webmcp-workflow');assert.match(metadata.name,/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
assert.ok(metadata.description.length>0&&metadata.description.length<=1024);assert.ok(!/[<>]/.test(metadata.description));
assert.ok(!/^\s*\[TODO:/m.test(skill),'Unfinished instructions');
const ui=await read('agents/openai.yaml'),fields={};assert.ok(ui.startsWith('interface:\n')||ui.startsWith('interface:\r\n'));
for(const line of ui.trimEnd().split(/\r?\n/).slice(1)){
 const match=line.match(/^  ([a-z_]+): ("(?:[^"\\]|\\.)*")$/);assert.ok(match,'Unsupported interface metadata line');fields[match[1]]=JSON.parse(match[2]);
}
assert.deepEqual(Object.keys(fields).sort(),['default_prompt','display_name','short_description']);
assert.ok([...fields.short_description].length>=25&&[...fields.short_description].length<=64);assert.ok(fields.default_prompt.includes('$'+metadata.name));
for(const name of ['SKILL.md','README.md','references/browser-session.md','references/environment.md','references/model-input.md','references/staged-modeling.md','references/modeling-receipts.md','references/diagnostics.md']){
 const content=await read(name);
 for(const match of content.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)){
  const link=match[1];if(/^https?:\/\//.test(link)||link.startsWith('#'))continue;
  const resolved=path.resolve(root,path.dirname(name),decodeURIComponent(link.split('#')[0]));
  const relative=path.relative(root,resolved);assert.ok(relative!=='..'&&!relative.startsWith('..'+path.sep)&&!path.isAbsolute(relative),'Reference escapes skill directory');
  assert.ok((await stat(resolved)).isFile(),'Reference must resolve to a file');
 }
}
const pkg=JSON.parse(await read('package.json'));assert.equal(pkg.name,metadata.name);
console.log('Skill metadata and local references passed.');
