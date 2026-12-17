const test = require('node:test');
const assert = require('node:assert');
const { buildRecruitTimeNotice, sendRecruitTimeNotice } = require('./recruitTimeNoticeService');

const FROM = '2026-12-18T11:00:00.000Z';
const TO = '2026-12-18T12:00:00.000Z';
const stamp = (iso) => `<t:${Date.parse(iso) / 1000}:f>`;

const notice = (overrides = {}) => ({
	guildId: 'g1',
	recruitId: 31,
	title: '금요_정기 *내전*',
	from: FROM,
	to: TO,
	members: [
		{ discordMemberId: '1', timeConflicts: [] },
		{ discordMemberId: '2', timeConflicts: [{ recruitId: 32, title: '다른 내전', startDate: TO }] },
	],
	...overrides,
});

const fakeClient = (onSend = () => {}) => {
	const sent = [];
	return {
		sent,
		guilds: { cache: new Map([['g1', { name: '테스트 클랜' }]]) },
		users: {
			fetch: async (id) => ({
				send: async (payload) => {
					onSend(id);
					sent.push([id, payload.content]);
				},
			}),
		},
	};
};

test('바뀌기 전후 시각을 보여 주고, 제목 마크다운과 멘션을 막는다', () => {
	const payload = buildRecruitTimeNotice(notice(), [], '테스트 클랜');
	assert.ok(payload.content.includes(`${stamp(FROM)} → ${stamp(TO)}`));
	assert.ok(payload.content.includes(String.raw`테스트 클랜 · **금요\_정기 \*내전\***`));
	assert.doesNotMatch(payload.content, /겹쳐요/);
	assert.deepStrictEqual(payload.allowedMentions, { parse: [] });
});

test('제목에 넣은 위장 링크는 링크가 되지 않는다', () => {
	const titles = [
		'[무료](https://a.kr)',
		'[[무료](https://a.kr)',
		'[a](b)[무료](https://a.kr)',
		String.raw`\[무료](https://a.kr)`,
		String.raw`https://a.kr\[무료](https://a.kr)`,
	];
	for (const title of titles) {
		const conflict = { recruitId: 1, title, startDate: TO };
		const { content } = buildRecruitTimeNotice(notice({ title }), [conflict], title);
		const live = content.replace(/\\./g, '');
		assert.ok(content.includes('무료'), title);
		assert.doesNotMatch(live, /[[\]]/, title);
	}
});

test('제목의 줄바꿈은 공백으로 바꿔 DM에 줄을 끼워 넣지 못하게 한다', () => {
	const { content } = buildRecruitTimeNotice(notice({ title: '내전\n# 공지' }));
	assert.ok(content.includes('**내전 # 공지**'));
});

test('시각이 null이면 모바시로 보여 준다', () => {
	assert.ok(buildRecruitTimeNotice(notice({ to: null })).content.includes(`${stamp(FROM)} → 모바시`));
});

test('신청자마다 보내고, 겹치는 사람에게만 겹친 내전을 알려 준다', async () => {
	const client = fakeClient();
	await sendRecruitTimeNotice(client, notice(), 0);
	assert.deepStrictEqual(client.sent.map(([id]) => id), ['1', '2']);
	assert.doesNotMatch(client.sent[0][1], /겹쳐요/);
	assert.ok(client.sent[1][1].includes(`- **다른 내전** ${stamp(TO)}`));
});

test('한 명에게 실패해도 나머지에게 보낸다', async (t) => {
	const warn = t.mock.method(console, 'warn', () => {});
	const client = fakeClient((id) => {
		if (id === '1') throw Object.assign(new Error('Cannot send'), { code: 50007 });
		if (id === '2') throw Object.assign(new Error('boom'), { code: 500 });
	});
	const members = ['1', '2', '3'].map((discordMemberId) => ({ discordMemberId, timeConflicts: [] }));
	await sendRecruitTimeNotice(client, notice({ members }), 0);
	assert.deepStrictEqual(client.sent.map(([id]) => id), ['3']);
	assert.strictEqual(warn.mock.callCount(), 1);
});

test('보내는 중에 시간이 또 바뀌면 예전 시간은 멈추고 새 시간만 보낸다', async () => {
	const later = '2026-12-18T13:00:00.000Z';
	let second;
	const client = fakeClient((id) => {
		if (id === '1' && !second) second = sendRecruitTimeNotice(client, notice({ from: TO, to: later }), 0);
	});
	await sendRecruitTimeNotice(client, notice(), 0);
	await second;
	assert.deepStrictEqual(client.sent.map(([id]) => id), ['1', '1', '2']);
	assert.ok(client.sent[2][1].includes(stamp(later)));
});

test('앞 알림을 못 받은 사람에게는 알고 있던 시각부터 보여 주고, 원래대로 돌아왔으면 보내지 않는다', async () => {
	const later = '2026-12-18T13:00:00.000Z';
	const changeAfterFirst = async (to) => {
		let second;
		const client = fakeClient((id) => {
			if (id === '1' && !second) second = sendRecruitTimeNotice(client, notice({ from: TO, to }), 0);
		});
		await sendRecruitTimeNotice(client, notice(), 0);
		await second;
		return client.sent;
	};

	const moved = await changeAfterFirst(later);
	assert.ok(moved[1][1].includes(`${stamp(TO)} → ${stamp(later)}`));
	assert.ok(moved[2][1].includes(`${stamp(FROM)} → ${stamp(later)}`));

	const reverted = await changeAfterFirst(FROM);
	assert.deepStrictEqual(reverted.map(([id]) => id), ['1', '1']);
});

test('다른 모집의 알림은 서로 멈추지 않는다', async () => {
	const client = fakeClient();
	await Promise.all([
		sendRecruitTimeNotice(client, notice(), 0),
		sendRecruitTimeNotice(client, notice({ recruitId: 99 }), 0),
	]);
	assert.strictEqual(client.sent.length, 4);
});
