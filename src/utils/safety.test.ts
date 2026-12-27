import test from 'node:test';
import assert from 'node:assert/strict';
import { checkCatastrophicBash, evaluateToolSafety } from './safety';

test('read-only tools are auto-approved across all safety modes', () => {
  assert.equal(evaluateToolSafety('ask', 'read_file').action, 'allow');
  assert.equal(evaluateToolSafety('ask', 'list_dir').action, 'allow');
  assert.equal(evaluateToolSafety('ask', 'search_files').action, 'allow');
});

test('ask and auto-edit modes enforce expected prompts', () => {
  assert.equal(evaluateToolSafety('ask', 'edit_file').action, 'prompt');
  assert.equal(evaluateToolSafety('ask', 'run_bash', 'ls -la').action, 'prompt');
  assert.equal(evaluateToolSafety('auto-edit', 'write_file').action, 'allow');
  assert.equal(evaluateToolSafety('auto-edit', 'edit_file').action, 'allow');
  assert.equal(evaluateToolSafety('auto-edit', 'run_bash', 'cargo test').action, 'prompt');
  assert.equal(evaluateToolSafety('auto', 'run_bash', 'cargo test').action, 'allow');
});

test('catastrophic bash commands are blocked even in auto mode', () => {
  assert.equal(evaluateToolSafety('auto', 'run_bash', 'rm -rf /').action, 'block');
  assert.equal(evaluateToolSafety('auto', 'run_bash', 'rm -rf /*').action, 'block');
  assert.equal(evaluateToolSafety('auto', 'run_bash', 'mkfs.ext4 /dev/sda1').action, 'block');
  assert.equal(
    evaluateToolSafety('auto', 'run_bash', 'dd if=/dev/zero of=/dev/sda bs=1M').action,
    'block'
  );
  assert.equal(evaluateToolSafety('auto', 'run_bash', ':(){ :|:& };:').action, 'block');
  assert.equal(evaluateToolSafety('auto', 'run_bash', 'chmod -R 777 /').action, 'block');
});

test('safe project-scoped rm command is not falsely blocked', () => {
  assert.equal(checkCatastrophicBash('rm -rf /tmp/dex-build-cache'), null);
  assert.equal(checkCatastrophicBash('rm -rf ./target/debug'), null);
  assert.equal(evaluateToolSafety('auto', 'run_bash', 'rm -rf /tmp/dex-build-cache').action, 'allow');
});
