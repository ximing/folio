import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'

const root = new URL('../entry/src/main/ets/', import.meta.url)
const source = ['data/Rules','components/Word','components/Pronunciation','reader/Activity','features/Discovery']
  .map(path => readFileSync(new URL(path + '.ets', root), 'utf8').replace(/^import .*$/gm, '')).join('\n')
const platform = [
  'export const textToSpeech = {}',
  'export const folio = {}',
  'export const timers = new Map()',
  'function setTimeout(callback, ms) { timers.set(callback, ms); return callback }',
  'function clearTimeout(timer) { timers.delete(timer) }'
].join('\n')
const { loginOrigin, registrationProblem, definitionText, Pronunciation, textToSpeech, timers, updatedLabel,
  pendingSeconds, folio } = await import('data:text/javascript;base64,' +
    Buffer.from(platform + '\n' + stripTypeScriptTypes(source)).toString('base64'))

test('manual entry accepts a bare HTTPS origin but never downgrades an explicit scheme or accepts credentials', () => {
  assert.equal(loginOrigin(' Reader.Example:443/ '), 'https://reader.example')
  assert.equal(loginOrigin('books.example:4000'), 'https://books.example:4000')
  assert.equal(loginOrigin('https://[::1]:8443/'), 'https://[::1]:8443')
  for (const origin of ['http://books.example', 'books.example/path','name@host.example','ftp://a.test', '', 'x.test?#']) {
    assert.throws(() => loginOrigin(origin))
  }
})

test('registration confirms the exact password and accepts an optional, bounded nickname', () => {
  assert.match(registrationProblem('1234567', '1234567', ''), /8/)
  assert.match(registrationProblem('abcdefgh', 'abcdefgh ', ''), /不一致/)
  assert.match(registrationProblem('abcdefgh', 'abcdefgh', '海'.repeat(65)), /昵称/)
  assert.equal(registrationProblem('abcdefgh', 'abcdefgh', ''), '')
  assert.equal(registrationProblem('abcdefgh', 'abcdefgh', '海'.repeat(64)), '')
})

test('copied definitions include original and lemma without extra empty lines', () => {
  assert.equal(definitionText([
    { word: 'went', phonetic: 'went', meaning: '过去式' }, { word: 'go', phonetic: '', meaning: '去' }
  ]), 'went  went\n过去式\n\ngo\n去')
})

test('offline speech times out on engine creation, releases a late engine and ignores obsolete events', async () => {
  const results = []
  const gate = Promise.withResolvers()
  const played = []
  const stopped = []
  const callbacks = []
  function engine(index) {
    return {
      setListener(listener) { callbacks[index] = listener },
      speak(word, params) { played.push({ word, ...params }) },
      stop() {},
      shutdown() { stopped.push(index) }
    }
  }
  textToSpeech.listVoices = async ({online}) => {
    assert.equal(online, 1)
    return [{language:'en-GB', person:0}, {language:'en-US', person:1}]
  }
  let count = 0
  textToSpeech.createEngine = async options => {
    assert.deepEqual(options, { language: 'en-US', person: 1, online: 1 })
    return ++count === 1 ? gate.promise : engine(count)
  }
  const speech = new Pronunciation()
  const done = message => results.push(message)
  const first = speech.play('book', 1, done)
  await new Promise(setImmediate)
  assert.deepEqual([...timers.values()], [6000])
  ;[...timers.keys()][0]()
  assert.match(results[0], /超时/)
  await speech.play('book', 0.7, done)
  gate.resolve(engine(1))
  await first
  assert.deepEqual(stopped, [1])
  assert.equal(played.length, 1)
  assert.equal(played[0].extraParams.speed, 0.7)
  callbacks[2].onStart(played[0].requestId)
  assert.deepEqual([...timers.values()], [15000])
  callbacks[2].onComplete(played[0].requestId)
  assert.equal(results[1], '')
  assert.equal(timers.size, 0)
  await speech.play('book', 1, done)
  callbacks[2].onError(played[0].requestId)
  assert.equal(results.length, 2)
  speech.close()
  callbacks[2].onComplete(played[1].requestId)
  assert.equal(results.length, 2)
  assert.equal(timers.size, 0)
  assert.deepEqual(stopped, [1, 2])
})

test('closing the word sheet during voice discovery does not start a new engine', async () => {
  const voices = Promise.withResolvers()
  textToSpeech.listVoices = () => voices.promise
  let engines = 0
  textToSpeech.createEngine = () => { engines++ }
  const speech = new Pronunciation()
  const request = speech.play('word', 1, () => assert.fail('closed'))
  speech.close()
  voices.resolve([])
  await request
  assert.equal(engines, 0)
  assert.equal(timers.size, 0)
})

test('pending activity derives only from the account queue, separately from cloud statistics', () => {
  folio.read = () => '[{"activeSeconds":27},{"activeSeconds":43},null,{"activeSeconds":-20},{"activeSeconds":99999}]'
  assert.equal(pendingSeconds(), 70)
  for (const invalid of ['[]', '{}', 'null', '']) {
    folio.read = () => invalid
    assert.equal(pendingSeconds(), 0)
  }
})

test('job timestamps show device-local date and time, missing dates stay empty', () => {
  assert.equal(updatedLabel(new Date(2026, 3, 9, 8, 5).toISOString()), '更新于 2026-04-09 08:05')
  assert.equal(updatedLabel(''), '')
})
