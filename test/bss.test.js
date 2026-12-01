import { test } from 'node:test';
import assert from 'node:assert/strict';
import { signedUrl } from '../src/aliyun-bss.js';

test('签名与阿里云文档示例一致', () => {
  const u = new URL(
    signedUrl('DescribeRegions', { Format: 'XML', Version: '2014-05-26' }, {
      keyId: 'testid',
      secret: 'testsecret',
      now: new Date('2016-02-23T12:46:24Z'),
      nonce: '3ee8c1b8-83d3-44af-a94f-4e0ad82fd6cf',
    }),
  );
  assert.equal(u.searchParams.get('Signature'), 'OLeaidS1JvxuMvnyHOwuJ+uX5qY=');
});
