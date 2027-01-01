import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classifyClubStatus, parseDownloadDraft, downloadDeadlineSeconds, isDownloadTerminal } from './privateClub.ts';

test('club status never reports online while the local Agent is disconnected or connecting', () => {
  assert.equal(classifyClubStatus('disconnected', 'online'), 'offline');
  assert.equal(classifyClubStatus('connecting', 'online'), 'reconnecting');
  assert.equal(classifyClubStatus('connected', 'offline'), 'offline');
  assert.equal(classifyClubStatus('connected', 'reconnecting'), 'reconnecting');
  assert.equal(classifyClubStatus('connected', 'online'), 'online');
  assert.equal(classifyClubStatus(null, null), 'reconnecting');
});

test('download draft derives only metadata and rejects non-HTTP(S), credentials and path names', () => {
  assert.deepEqual(parseDownloadDraft('https://example.org/files/file%20one.zip?access=synthetic', ''), {
    host: 'example.org',
    fileName: 'file one.zip',
    extension: '.zip',
  });
  assert.deepEqual(parseDownloadDraft('https://example.org/download', 'report.pdf'), {
    host: 'example.org',
    fileName: 'report.pdf',
    extension: '.pdf',
  });
  assert.deepEqual(parseDownloadDraft('http://example.org/setup.exe', ''), {
    host: 'example.org',
    fileName: 'setup.exe',
    extension: '.exe',
  });
  assert.equal(parseDownloadDraft('https://example.org:8080/setup.exe', ''), null);
  assert.equal(parseDownloadDraft('file:///C:/file.txt', ''), null);
  assert.equal(parseDownloadDraft('https://user:pass@example.org/file.txt', ''), null);
  assert.equal(parseDownloadDraft('https://example.org/file.txt', '../bad.txt'), null);
  assert.equal(parseDownloadDraft('https://example.org/%2Fbad.zip', ''), null);
});

test('download deadline uses actual expiresAt, and only native terminal states stop polling', () => {
  assert.equal(downloadDeadlineSeconds('2030-01-01T00:02:00Z', Date.parse('2030-01-01T00:00:00Z')), 120);
  assert.equal(downloadDeadlineSeconds('2030-01-01T00:02:00Z', Date.parse('2030-01-01T00:02:01Z')), 0);
  assert.equal(downloadDeadlineSeconds('invalid', 0), null);
  for (const state of ['pending', 'approved', 'consumed', 'downloading'])
    assert.equal(isDownloadTerminal(state), false);
  for (const state of ['rejected', 'denied', 'expired', 'cancelled', 'completed', 'failed'])
    assert.equal(isDownloadTerminal(state), true);
});
