import { test } from 'node:test'
import assert from 'node:assert/strict'
import { liftsSuppression, parseCampaignPhrase } from '../../src/detect/index.js'

const STOPS = [
  'stop campaign',
  'Stop campaign.',
  'STOP CAMPAIGN!',
  '"stop campaign"',
  'Please stop the campaign.',
  'ok, stop campaign',
  'Can you stop the campaign?',
  'Cancel the translation campaign please',
  'Stop the campaign and just fix the parser instead.',
  "I'd like to stop the campaign.",
  "Let's end this campaign now.",
  'campaign off',
  'No campaign, just port the parser by hand.',
  'Looks wrong.\nstop campaign',
]
const STARTS = [
  'start campaign',
  'Start campaign again.',
  'resume the campaign',
  'Please restart the translation campaign.',
  'campaign on',
  'Can you start the campaign again?',
  'ok, start campaign and begin with the utilities',
]
const NEITHER = [
  'Say "stop campaign" to run it as an ordinary task.',
  "Don't stop the campaign.",
  'What does stop campaign do?',
  'Should I stop campaign mode?',
  'The stop campaign button is hard to find.',
  'Port this whole codebase from C++ to Rust.',
  'start with the leaf utilities',
  'Run campaign analytics for the marketing site.',
  '```\nstop campaign\n```',
  'Explain `start campaign` to me.',
  '',
]

test('typed "stop campaign" phrases', () => {
  for (const text of STOPS) assert.equal(parseCampaignPhrase(text), 'stop', text)
})

test('typed "start campaign" phrases', () => {
  for (const text of STARTS) assert.equal(parseCampaignPhrase(text), 'start', text)
})

test('quotes, negations, questions about it, code and ordinary words are not phrases', () => {
  for (const text of NEITHER) assert.equal(parseCampaignPhrase(text), null, text)
})

test('when a message holds both, the last one wins', () => {
  assert.equal(parseCampaignPhrase('Stop campaign. Actually, start campaign.'), 'start')
  assert.equal(parseCampaignPhrase('Start campaign. No wait, stop campaign.'), 'stop')
})

test('what lifts the suppression after a stop', () => {
  assert.equal(liftsSuppression('start campaign'), true)
  assert.equal(liftsSuppression('Port this whole codebase from C++ to Rust as a campaign.'), true)
  assert.equal(liftsSuppression('Port this whole codebase from C++ to Rust and keep behaviour identical.'), false)
  assert.equal(liftsSuppression('Gradually move the codebase to Rust, start with the leaf utilities.'), false)
  assert.equal(liftsSuppression('Port it to Rust, but not as a campaign.'), false)
  assert.equal(liftsSuppression("Port it to Rust without a campaign."), false)
  assert.equal(liftsSuppression('Say "campaign" again and I will scream.'), false)
})
