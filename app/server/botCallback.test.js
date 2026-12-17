const test = require('node:test');
const assert = require('node:assert');
const { once } = require('node:events');
const botCallback = require('./botCallback');

const SECRET = 'test-secret';
const PORT = 40000 + Math.floor(Math.random() * 10000);

process.env.DISCORD_BOT_SECRET = SECRET;
process.env.BOT_CALLBACK_PORT = String(PORT);
process.env.DONATION_CHANNEL_ID = 'donation-ch';

const channels = new Map();
const channel = (id) => {
	const sent = [];
	channels.set(id, { id, sent, send: async (p) => sent.push(p) });
	return sent;
};
const dms = [];
const client = {
	channels: { cache: { get: (id) => channels.get(id) } },
	users: { fetch: async (id) => ({ id, send: async (p) => dms.push([id, p]) }) },
};

let server;
test.before(async () => {
	server = botCallback.start(client);
	await once(server, 'listening');
});
test.after(() => server.close());

const post = (path, body, secret = SECRET) =>
	fetch(`http://127.0.0.1:${PORT}${path}`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json', 'x-discord-bot': secret },
		body: typeof body === 'string' ? body : JSON.stringify(body),
	});

const donation = {
	id: 1, discordMemberId: '2', amount: 5000, message: null, depositorName: '홍길동',
	displayName: null, isAnonymous: true, status: 'pending', createDate: '2026-12-01T10:00:00.000Z',
};

test('후원 알림을 관리 채널에 올린다', async () => {
	const sent = channel('donation-ch');
	const res = await post('/post-donation', donation);
	assert.strictEqual(res.status, 200);
	assert.strictEqual(sent.length, 1);
});

test('후원 필수 필드가 없으면 400', async () => {
	const res = await post('/post-donation', { id: 1 });
	assert.strictEqual(res.status, 400);
});

test('본문이 null이어도 서버가 죽지 않고 400', async () => {
	const res = await post('/post-donation', 'null');
	assert.strictEqual(res.status, 400);
});

test('다음 코드 게시는 그대로 동작한다', async () => {
	const sent = channel('code-ch');
	const res = await post('/post-next-code', { channelId: 'code-ch', code: 'KR-ABC', remaining: 2 });
	assert.strictEqual(res.status, 200);
	assert.match(sent[0], /KR-ABC[\s\S]*남은 코드 2개/);
});

test('시크릿이 틀리면 경로가 있어도 본문 없는 404로 위장', async () => {
	const sent = channel('donation-ch');
	const res = await post('/post-donation', donation, 'wrong');
	assert.strictEqual(res.status, 404);
	assert.strictEqual(await res.text(), '');
	assert.strictEqual(sent.length, 0);
});

test('다음 코드: 필드 누락 400, 없는 채널 404, 게시 실패 502 응답 본문이 그대로다', async () => {
	let res = await post('/post-next-code', { channelId: 'code-ch' });
	assert.deepStrictEqual([res.status, await res.json()], [400, { status: 'error', reason: 'missing_fields' }]);

	res = await post('/post-next-code', { channelId: 'nowhere', code: 'X' });
	assert.deepStrictEqual([res.status, await res.json()], [404, { status: 'error', reason: 'channel_not_found' }]);

	channels.set('broken-ch', { id: 'broken-ch', send: async () => { throw new Error('boom'); } });
	res = await post('/post-next-code', { channelId: 'broken-ch', code: 'X' });
	assert.deepStrictEqual([res.status, await res.json()], [502, { status: 'error', reason: 'post_failed' }]);
});

test('깨진 JSON은 400 invalid_json', async () => {
	const res = await post('/post-next-code', '{');
	assert.deepStrictEqual([res.status, await res.json()], [400, { status: 'error', reason: 'invalid_json' }]);
});

test('POST가 아니면 404', async () => {
	const res = await fetch(`http://127.0.0.1:${PORT}/post-donation`, { headers: { 'x-discord-bot': SECRET } });
	assert.strictEqual(res.status, 404);
});

test('없는 경로·프로토타입 키는 404', async () => {
	for (const path of ['/unknown', '/toString', '/__proto__']) {
		const res = await post(path, {});
		assert.strictEqual(res.status, 404, path);
	}
});

test('롤 계정 연동 결과를 본인 DM으로 보낸다', async () => {
	const res = await post('/post-riot-link', { result: 'verified', discordMemberId: '42', riotName: 'A', riotTag: 'KR1' });
	assert.strictEqual(res.status, 200);
	assert.strictEqual(dms.at(-1)[0], '42');
});

test('롤 계정 연동: 결과 값이 틀리거나 필드가 없으면 400', async () => {
	let res = await post('/post-riot-link', { result: 'done', discordMemberId: '42', riotName: 'A', riotTag: 'KR1' });
	assert.strictEqual(res.status, 400);
	res = await post('/post-riot-link', { result: 'expired', discordMemberId: '42' });
	assert.strictEqual(res.status, 400);
});

test('모집 시간 변경은 받았다고 먼저 답하고 신청자에게 DM을 보낸다', async () => {
	const res = await post('/post-recruit-time', {
		guildId: 'g1', recruitId: 31, title: '내전', from: '2026-12-18T11:00:00.000Z', to: null,
		members: [{ discordMemberId: '77', timeConflicts: [] }],
	});
	assert.strictEqual(res.status, 202);
	await new Promise((resolve) => setTimeout(resolve, 50));
	assert.strictEqual(dms.at(-1)[0], '77');
});

test('모집 시간 변경: 신청자가 없거나 필드가 없으면 400', async () => {
	let res = await post('/post-recruit-time', { recruitId: 31, title: '내전', members: [] });
	assert.strictEqual(res.status, 400);
	res = await post('/post-recruit-time', { recruitId: 31, members: [{ discordMemberId: '77' }] });
	assert.strictEqual(res.status, 400);
	res = await post('/post-recruit-time', { recruitId: 31, title: '내전', members: [null] });
	assert.strictEqual(res.status, 400);
});
