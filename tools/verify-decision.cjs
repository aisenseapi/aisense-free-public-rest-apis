// Node 24. Verify a downloaded Try aamio decision locally. A valid NO also exits with 0.
'use strict';
const { readFileSync, statSync } = require('node:fs');
const { registerHooks } = require('node:module');
const { resolve } = require('node:path');
const { pathToFileURL } = require('node:url');

const usage = 'Usage: node tools/verify-decision.cjs receipt.json [--responder PUBLIC_KEY]';

// Use the same two local modules and strict Ed25519 verifier as the browser.
function loadModules() {
  const web = resolve(__dirname, '../web');
  const page = readFileSync(resolve(web, 'try-aamio.html'), 'utf8');
  const { imports } = JSON.parse(page.match(/<script type="importmap">([\s\S]*?)<\/script>/)[1]);
  const modules = new Map(['aamio', 'tweetnacl'].map(name => [
    name, pathToFileURL(resolve(web, '.' + imports[name])).href,
  ]));
  const hook = registerHooks({
    resolve(name, context, next) {
      return modules.has(name) ? { shortCircuit: true, url: modules.get(name) } : next(name, context);
    },
  });
  try {
    return { sdk: require('aamio'), decision: require('../web/assets/try-aamio-decision.js') };
  } finally {
    hook.deregister();
  }
}

function fail(message, code = 1) {
  console.error(message);
  return code;
}

function main(args) {
  if (args.length === 1 && args[0] === '--help') {
    console.log(usage);
    return 0;
  }
  const [file, option, expected] = args;
  if (args.length !== 1 && !(args.length === 3 && option === '--responder')) return fail(usage, 2);
  if (expected !== undefined && (!/^[A-Za-z0-9_-]{43}$/.test(expected) ||
      Buffer.from(expected, 'base64url').toString('base64url') !== expected)) {
    return fail('Supply the full 43-character responder public key.', 2);
  }
  let bytes;
  try {
    const stat = statSync(file);
    if (!stat.isFile() || stat.size > 65536) return fail('Expected a receipt file up to 64 KiB.', 2);
    bytes = readFileSync(file);
  } catch {
    return fail('Cannot read the receipt file.', 2);
  }
  const { sdk, decision } = loadModules();
  let receipt;
  try {
    receipt = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (decision.verifyReceipt(receipt, sdk.verify) !== true) return fail('Invalid decision receipt.');
  } catch {
    return fail('Invalid decision receipt.');
  }
  if (expected && receipt.question.to !== expected) return fail('Responder key mismatch.');
  // A signature does not make someone else's terminal control characters safe.
  const words = JSON.stringify(receipt.question.words).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,
    ch => '\\u{' + ch.codePointAt(0).toString(16) + '}');
  console.log('Both signatures verified. Answer ' + receipt.answer.choice);
  console.log('Signed question ' + words);
  console.log(expected ? 'Responder key matches the supplied key.' :
    'To check the responder, use --responder with a public key confirmed separately.');
  console.log('Key ownership and device times need independent confirmation.');
  return 0;
}

module.exports = { loadModules };
if (require.main === module) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch {
    process.exitCode = fail('Cannot load the local verifier. Use Node 24 with the matching web files.', 2);
  }
}
