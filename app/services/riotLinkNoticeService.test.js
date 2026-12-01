const test = require('node:test');
const assert = require('node:assert');
const { buildRiotLinkNotice, sendRiotLinkNotice } = require('./riotLinkNoticeService');

const notice = (overrides = {}) => ({
	result: 'verified',
	discordMemberId: '42',
	riotName: 'Hide_on *bush*',
	riotTag: 'KR1',
	...overrides,
});

const fakeClient = ({ fetchFails, sendError } = {}) => {
	const sent = [];
	const client = {
		sent,
		users: {
			fetch: async (id) => {
				if (fetchFails) throw Object.assign(new Error('Unknown User'), { code: 10013 });
				return {
					id,
					send: async (payload) => {
						if (sendError) throw sendError;
						sent.push([id, payload]);
					},
				};
			},
		},
	};
	return client;
};

test('성공 알림: 계정 이름 마크다운을 이스케이프하고 멘션을 막는다', () => {
	const payload = buildRiotLinkNotice(notice());
	assert.match(payload.content, /연동 완료/);
	assert.ok(payload.content.includes(String.raw`Hide\_on \*bush\*#KR1`));
	assert.deepStrictEqual(payload.allowedMentions, { parse: [] });
});

test('만료 알림은 다시 시작하라고 안내한다', () => {
	assert.match(buildRiotLinkNotice(notice({ result: 'expired' })).content, /시간 만료[\s\S]*다시 시작/);
});

test('본인에게 DM을 보낸다', async () => {
	const client = fakeClient();
	assert.strictEqual(await sendRiotLinkNotice(client, notice()), 'sent');
	assert.strictEqual(client.sent[0][0], '42');
});

test('DM을 닫아 둔 사용자는 dm_closed, 그 밖의 실패는 failed로 예외 없이 돌려준다', async (t) => {
	t.mock.method(console, 'warn', () => {});
	const closed = fakeClient({ sendError: Object.assign(new Error('Cannot send'), { code: 50007 }) });
	assert.strictEqual(await sendRiotLinkNotice(closed, notice()), 'dm_closed');
	assert.strictEqual(await sendRiotLinkNotice(fakeClient({ fetchFails: true }), notice()), 'failed');
});
