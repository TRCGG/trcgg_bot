const test = require('node:test');
const assert = require('node:assert');
const donationClient = require('../client/donationClient');
const { EmbedBuilder } = require('discord.js');
const { BotError, ROUTE_NOT_FOUND_TYPE } = require('../utils/errors');
const service = require('./donationService');

const ADMIN = '111';
process.env.ADMIN_ID = ADMIN;
process.env.DONATION_CHANNEL_ID = 'donation-ch';

const pending = (overrides = {}) => ({
	id: 7,
	discordMemberId: '222',
	amount: 1234567,
	message: '@everyone 응원해요',
	depositorName: '홍*동',
	displayName: '커피요정',
	isAnonymous: false,
	status: 'pending',
	processedBy: null,
	processedDate: null,
	createDate: '2026-12-01T10:00:00.000Z',
	...overrides,
});

const fakeChannel = (id = 'donation-ch') => {
	const sent = [];
	return { id, sent, send: async (p) => sent.push(p) };
};

const buttonInteraction = ({ customId, userId = ADMIN, message, editReplyFails = false }) => {
	const calls = [];
	const interaction = {
		calls,
		customId,
		message,
		isButton: () => true,
		user: { id: userId },
		deferred: false,
		replied: false,
		reply: async (p) => { interaction.replied = true; calls.push(['reply', p]); },
		deferUpdate: async () => { interaction.deferred = true; calls.push(['deferUpdate']); },
		editReply: async (p) => {
			calls.push(['editReply', p]);
			if (editReplyFails) throw Object.assign(new Error('Unknown Message'), { code: 10008 });
		},
		followUp: async (p) => calls.push(['followUp', p]),
	};
	return interaction;
};

const stubDecide = (impl) => {
	const seen = [];
	donationClient.decide = async (...args) => { seen.push(args); return impl(...args); };
	return seen;
};

test('대기 메시지: 금액 콤마, 승인/거절 버튼, 멘션 알림 차단, 사용자 입력 마크다운 이스케이프', () => {
	const payload = service.buildDonationMessage(pending());
	const embed = payload.embeds[0].toJSON();
	const field = (name) => embed.fields.find((f) => f.name === name).value;

	assert.strictEqual(field('금액'), '1,234,567원');
	assert.strictEqual(field('입금자명'), '홍\\*동');
	assert.strictEqual(field('후원자'), '<@222>');
	assert.deepStrictEqual(payload.allowedMentions, { parse: [] });
	const ids = payload.components[0].toJSON().components.map((c) => c.custom_id);
	assert.deepStrictEqual(ids, ['donation:confirmed:7', 'donation:rejected:7']);
});

test('익명이면 공개 표시는 익명, 한마디가 없으면 (없음)', () => {
	const embed = service.buildDonationMessage(pending({ isAnonymous: true, displayName: null, message: null }))
		.embeds[0].toJSON();
	assert.strictEqual(embed.fields.find((f) => f.name === '공개 표시').value, '익명');
	assert.strictEqual(embed.fields.find((f) => f.name === '한마디').value, '(없음)');
});

test('처리된 메시지는 버튼이 없고 처리자를 보여준다', () => {
	const payload = service.buildDonationMessage(
		pending({ status: 'rejected', processedBy: ADMIN, processedDate: '2026-12-01T11:00:00.000Z' }),
	);
	assert.deepStrictEqual(payload.components, []);
	assert.match(payload.embeds[0].toJSON().fields.at(-1).value, /^❌ 거절 — <@111>/);
});

test('새 후원은 설정된 관리 채널에 올린다', async () => {
	const channel = fakeChannel();
	const client = { channels: { cache: { get: (id) => (id === 'donation-ch' ? channel : undefined) } } };

	assert.strictEqual(await service.postDonation(client, pending()), true);
	assert.strictEqual(channel.sent.length, 1);
});

test('관리 채널이 설정되지 않으면 올리지 않고 false', async () => {
	const saved = process.env.DONATION_CHANNEL_ID;
	delete process.env.DONATION_CHANNEL_ID;
	try {
		const client = { channels: { cache: { get: () => assert.fail('채널을 찾으면 안 된다') } } };
		assert.strictEqual(await service.postDonation(client, pending()), false);
	} finally {
		process.env.DONATION_CHANNEL_ID = saved;
	}
});

test('관리자가 승인을 누르면 백엔드에 처리자를 넘기고 메시지를 처리 결과로 바꾼다', async () => {
	const seen = stubDecide(async () => pending({
		status: 'confirmed', processedBy: ADMIN, processedDate: '2026-12-01T11:00:00.000Z',
	}));
	const interaction = buttonInteraction({ customId: 'donation:confirmed:7' });

	assert.strictEqual(await service.handleDonationInteraction(interaction), true);

	assert.deepStrictEqual(seen, [[7, 'confirmed', ADMIN]]);
	assert.deepStrictEqual(interaction.calls.map(([op]) => op), ['deferUpdate', 'editReply']);
	assert.deepStrictEqual(interaction.calls[1][1].components, []);
});

test('관리자가 아니면 백엔드를 부르지 않고 본인에게만 거절', async () => {
	const seen = stubDecide(async () => assert.fail('호출되면 안 된다'));
	const interaction = buttonInteraction({ customId: 'donation:confirmed:7', userId: '999' });

	await service.handleDonationInteraction(interaction);

	assert.strictEqual(seen.length, 0);
	const [[op, payload]] = interaction.calls;
	assert.strictEqual(op, 'reply');
	assert.ok(payload.flags);
});

test('이미 처리된 후원(409)이면 버튼을 내리고 현재 상태를 알려준다', async () => {
	stubDecide(async () => { throw new BotError('Donation already rejected', 409, { expected: true }); });
	const interaction = buttonInteraction({ customId: 'donation:confirmed:7' });

	await service.handleDonationInteraction(interaction);

	assert.deepStrictEqual(interaction.calls.map(([op]) => op), ['deferUpdate', 'editReply', 'followUp']);
	assert.deepStrictEqual(interaction.calls[1][1], { components: [] });
	assert.match(interaction.calls[2][1].content, /이미 처리된 후원입니다 \(❌ 거절\)/);
});

test('백엔드 오류면 버튼을 남겨 두고 다시 누르라고 알린다', async () => {
	stubDecide(async () => { throw new BotError('서버에 연결할 수 없습니다', 0); });
	const interaction = buttonInteraction({ customId: 'donation:rejected:7' });

	await service.handleDonationInteraction(interaction);

	assert.deepStrictEqual(interaction.calls.map(([op]) => op), ['deferUpdate', 'followUp']);
	assert.match(interaction.calls[1][1].content, /다시 눌러/);
});

test('다른 기능의 버튼은 건드리지 않는다', async () => {
	const interaction = buttonInteraction({ customId: 'recruit:join:1' });
	assert.strictEqual(await service.handleDonationInteraction(interaction), false);
	assert.strictEqual(interaction.calls.length, 0);
});

const message = ({ authorId = ADMIN, channel = fakeChannel() } = {}) => {
	const replies = [];
	return {
		replies,
		channel,
		author: { id: authorId },
		reply: async (p) => replies.push(p),
	};
};

test('!후원대기: 관리 채널 밖에서는 입금자명이 새지 않게 거절', async () => {
	donationClient.get_pending = async () => assert.fail('호출되면 안 된다');
	const msg = message({ channel: fakeChannel('public-ch') });

	await service.postPendingList(msg);

	assert.match(String(msg.replies[0]?.content ?? msg.replies[0]), /관리 채널에서만/);
});

test('!후원대기: 대기 건마다 버튼 메시지를 올린다', async () => {
	donationClient.get_pending = async () => [pending({ id: 1 }), pending({ id: 2 })];
	const msg = message();

	await service.postPendingList(msg);

	assert.strictEqual(msg.channel.sent.length, 2);
});

test('사용자 입력의 [텍스트](링크)는 클릭되지 않게 이스케이프한다', () => {
	const embed = service.buildDonationMessage(pending({ message: '[여기](https://evil.example)' })).embeds[0].toJSON();
	assert.ok(embed.fields.find((f) => f.name === '한마디').value.startsWith('\\[여기]'));
});

test('날짜가 없거나 깨졌으면 <t:NaN>이 아니라 - 로 표시한다', () => {
	const embed = service.buildDonationMessage(pending({ createDate: undefined })).embeds[0].toJSON();
	assert.strictEqual(embed.fields.find((f) => f.name === '접수').value, '-');
});

test('409면 원래 메시지를 이미 처리된 모양(색·처리 필드)으로 바꾼다', async () => {
	stubDecide(async () => { throw new BotError('Donation already confirmed', 409, { expected: true }); });
	const original = service.buildDonationMessage(pending()).embeds[0].toJSON();
	const interaction = buttonInteraction({ customId: 'donation:rejected:7', message: { embeds: [original] } });

	await service.handleDonationInteraction(interaction);

	const edited = interaction.calls[1][1];
	assert.deepStrictEqual(edited.components, []);
	const embed = EmbedBuilder.from(edited.embeds[0]).toJSON();
	assert.strictEqual(embed.color, 0x57f287);
	assert.match(embed.fields.at(-1).value, /✅ 승인 \(다른 메시지에서 처리\)/);
});

test('백엔드 처리 뒤 메시지 수정이 실패하면 다시 누르라고 하지 않고 완료됐다고 알린다', async () => {
	stubDecide(async () => pending({ status: 'confirmed', processedBy: ADMIN, processedDate: '2026-12-01T11:00:00.000Z' }));
	const interaction = buttonInteraction({ customId: 'donation:confirmed:7', editReplyFails: true });

	await service.handleDonationInteraction(interaction);

	const [op, payload] = interaction.calls.at(-1);
	assert.strictEqual(op, 'followUp');
	assert.match(payload.content, /✅ 승인 완료됐지만 메시지를 고치지 못했습니다/);
	assert.doesNotMatch(payload.content, /다시 눌러/);
});

test('라우트 자체가 없는 404는 없는 후원으로 보지 않고 버튼을 남긴다', async () => {
	stubDecide(async () => { throw new BotError('Not Found', 404, { expected: true, type: ROUTE_NOT_FOUND_TYPE }); });
	const interaction = buttonInteraction({ customId: 'donation:confirmed:7' });

	await service.handleDonationInteraction(interaction);

	assert.deepStrictEqual(interaction.calls.map(([op]) => op), ['deferUpdate', 'followUp']);
	assert.match(interaction.calls[1][1].content, /다시 눌러/);
});

test('없는 후원(404)이면 버튼을 내리고 알린다', async () => {
	stubDecide(async () => { throw new BotError('Donation not found', 404, { expected: true }); });
	const interaction = buttonInteraction({ customId: 'donation:confirmed:7' });

	await service.handleDonationInteraction(interaction);

	assert.deepStrictEqual(interaction.calls[1][1], { components: [] });
	assert.match(interaction.calls[2][1].content, /없는 후원/);
});

test('!후원대기: 관리자가 아니면 조회하지 않는다', async () => {
	donationClient.get_pending = async () => assert.fail('호출되면 안 된다');
	const msg = message({ authorId: '999' });

	await service.postPendingList(msg);

	assert.match(String(msg.replies[0]?.content ?? msg.replies[0]), /관리자만/);
});

test('!후원대기: 10건이 꽉 차면 다시 입력하라는 안내를 덧붙인다', async () => {
	donationClient.get_pending = async () => Array.from({ length: 10 }, (_, i) => pending({ id: i + 1 }));
	const msg = message();

	await service.postPendingList(msg);

	assert.strictEqual(msg.channel.sent.length, 11);
	assert.match(String(msg.channel.sent.at(-1)), /다시 `!후원대기`/);
});
