const http = require('node:http');
const { safeSend } = require('../utils/discordUtils');
const { postDonation } = require('../services/donationService');
const { sendRecruitTimeNotice } = require('../services/recruitTimeNoticeService');
const { RESULTS: RIOT_LINK_RESULTS, sendRiotLinkNotice } = require('../services/riotLinkNoticeService');

/**
 * 백엔드 → 봇 콜백 수신용 경량 HTTP 서버 (TRC-226 단계 2)
 *
 * 불변식:
 * - 반드시 127.0.0.1(localhost)에만 바인드한다 — 외부 노출 금지.
 * - x-discord-bot 헤더가 env DISCORD_BOT_SECRET과 일치할 때만 처리, 불일치 시 404로 위장.
 * - 서버 기동 실패(포트 충돌 등)해도 봇 본체는 죽지 않는다 (!다음코드·!후원대기 수동 폴백으로 운영 가능).
 *
 * express는 봇 의존성에 없으므로 node:http만 사용(새 의존성 추가 금지).
 */

const DEFAULT_PORT = 19902;
const MAX_BODY_BYTES = 1e6; // 과대 페이로드 방어

const json = (res, status, body) =>
	res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));

const postNextCode = async (client, body, res) => {
	const { channelId, code, remaining } = body;
	if (!channelId || !code) {
		json(res, 400, { status: 'error', reason: 'missing_fields' });
		return;
	}

	try {
		const channel = client.channels.cache.get(channelId);
		if (!channel) {
			json(res, 404, { status: 'error', reason: 'channel_not_found' });
			return;
		}

		const remainingText =
			remaining !== undefined && remaining !== null ? `\n:ticket: 남은 코드 ${remaining}개` : '';
		const sent = await safeSend(
			channel,
			`:arrow_forward: **다음 코드**\n\`\`\`${code}\`\`\`${remainingText}`,
		);

		if (!sent) {
			json(res, 502, { status: 'error', reason: 'post_failed' });
			return;
		}

		json(res, 200, { status: 'ok' });
	} catch (error) {
		console.error('[botCallback] 코드 게시 실패:', error);
		json(res, 500, { status: 'error', reason: 'post_failed' });
	}
};

// 백엔드는 이 응답을 로그로만 남긴다. 게시가 빠지면 관리자가 !후원대기로 다시 올린다.
const postDonationNotice = async (client, body, res) => {
	if (!body.id || !body.amount) {
		json(res, 400, { status: 'error', reason: 'missing_fields' });
		return;
	}

	try {
		const sent = await postDonation(client, body);
		json(res, sent ? 200 : 502, sent ? { status: 'ok' } : { status: 'error', reason: 'post_failed' });
	} catch (error) {
		console.error('[botCallback] 후원 알림 게시 실패:', error);
		json(res, 500, { status: 'error', reason: 'post_failed' });
	}
};

const postRiotLinkNotice = async (client, body, res) => {
	if (!RIOT_LINK_RESULTS.includes(body.result) || !body.discordMemberId || !body.riotName || !body.riotTag) {
		json(res, 400, { status: 'error', reason: 'missing_fields' });
		return;
	}

	// DM을 닫아 둔 사용자는 흔하고 고칠 방법도 없어, 백엔드가 실패로 기록하지 않게 200으로 답한다.
	const outcome = await sendRiotLinkNotice(client, body);
	if (outcome === 'failed') {
		json(res, 502, { status: 'error', reason: 'dm_failed' });
		return;
	}
	json(res, 200, outcome === 'dm_closed' ? { status: 'ok', reason: 'dm_closed' } : { status: 'ok' });
};

const postRecruitTimeNotice = async (client, body, res) => {
	const members = Array.isArray(body.members) ? body.members : [];
	if (!body.recruitId || !body.title || members.length === 0 || !members.every((m) => m?.discordMemberId)) {
		json(res, 400, { status: 'error', reason: 'missing_fields' });
		return;
	}

	// 다 보내는 데 수십 초가 걸려 백엔드 제한 시간(5초)을 넘기므로, 받았다고 먼저 답한다.
	sendRecruitTimeNotice(client, body);
	json(res, 202, { status: 'ok' });
};

const ROUTES = {
	'/post-next-code': postNextCode,
	'/post-donation': postDonationNotice,
	'/post-riot-link': postRiotLinkNotice,
	'/post-recruit-time': postRecruitTimeNotice,
};

/**
 * @param {import('discord.js').Client} client
 * @returns {http.Server}
 */
const start = (client) => {
	const secret = process.env.DISCORD_BOT_SECRET;
	const port = Number(process.env.BOT_CALLBACK_PORT) || DEFAULT_PORT;

	const server = http.createServer((req, res) => {
		const route = Object.hasOwn(ROUTES, req.url) ? ROUTES[req.url] : undefined;
		if (req.method !== 'POST' || !route) {
			res.writeHead(404).end();
			return;
		}

		// 시크릿 검증 실패 시 404로 위장(엔드포인트 은닉).
		if (!secret || req.headers['x-discord-bot'] !== secret) {
			res.writeHead(404).end();
			return;
		}

		let raw = '';
		let aborted = false;
		req.on('data', (chunk) => {
			raw += chunk;
			if (raw.length > MAX_BODY_BYTES) {
				aborted = true;
				res.writeHead(413).end();
				req.destroy();
			}
		});

		req.on('end', async () => {
			if (aborted) return;

			let body;
			try {
				body = JSON.parse(raw || '{}');
			} catch (e) {
				json(res, 400, { status: 'error', reason: 'invalid_json' });
				return;
			}

			await route(client, body ?? {}, res);
		});
	});

	// 포트 충돌 등 기동 실패 — 봇 본체는 계속 동작.
	server.on('error', (err) => {
		console.error(`[botCallback] 서버 기동 실패(port=${port}):`, err.message);
	});

	server.listen(port, '127.0.0.1', () => {
		console.log(`[botCallback] 콜백 서버 기동: http://127.0.0.1:${port}`);
	});

	return server;
};

module.exports = { start };
