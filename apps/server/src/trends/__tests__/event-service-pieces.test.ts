import { describe, expect, it } from "bun:test";

import { isServicePieceTitle } from "../services/event-service-pieces";

// Headlines from production on 2026-12-06.
const SERVICE_PIECES = [
	"How to rename a Bluetooth device on your iPhone, iPad and Mac",
	"How long do solar batteries usually last?",
	"Common problems with Fitbit devices and how to fix them",
	"5 Android phones that outlast the iPhone 18 Pro on battery life",
	"10 fun tiny gadgets you've probably never heard of",
	"What is a solar inverter and how does it work?",
	"Clear cache vs. clear storage on Android: What's the difference?",
	"The pros and cons of overclocking your PC's GPU",
	"Here's where Samsung's One UI still has room to improve",
	"15 iMessage settings you might want to disable",
	"External vs. internal antenna: Does it really matter which your router uses?",
	"Android 17 lets you customize your phone's lock screen to your heart's desire – here's how",
	"Why you probably shouldn't put your laptop in airplane seat pockets",
	"Why iPhones hold their value better than most Android phones",
	"Corsair TC80 Gaming Chair Review: A balance of affordability and comfort",
	"XGIMI Elfin Flip 4K projector review: Impressive picture quality in a compact package",
	"The Verge’s 2026 holiday gift guide",
	"Google’s easy-to-use mesh router is on sale for nearly a third of its usual price",
	"Score a 3D printer for as low as $199 before the holidays, thanks to these huge winter sale discounts",
	"Hallmark’s PlayStation ornament is a great console replica for just $20",
	"Go ad-free with Tom's Hardware Premium and unlock this week's bonus stories",
	"5 books to help you find direction in bewildering times",
	"The best laptops for 2026",
	"Video Friday: The Robot You’ll Want to Hug",
	"Ask Ethan: Did the Universe begin with inflation or the Big Bang?",
	"Presentation: The Hidden Power of Boring Problems",
	"This Week’s Awesome Tech Stories From Around the Web (Through December 5)",
	"Mini PCs, E Ink tablets, and Purism’s next Linux phone will have a RISC-V RVA23 chip : Liliputing News Roundup",
	"The Geminid Meteor Shower Will Soon Be at Its Peak. Here’s How to Watch It",
	"浏览器扩展合集：实用而有趣的浏览器扩展，我们又为你找到了这 7 款",
	"本周看什么 | 最近值得一看的 9 部作品",
	"新玩意 257｜少数派的编辑们最近买了啥？",
	"Oura Ring 5 体验：一枚替代不了手表的戒指",
];

const NEWS = [
	"Best Buy accused of taking 4TB Samsung SSD during laptop warranty repair",
	"Micron exits mobile NAND storage business for smartphones after dropping its Crucial retail sales",
	"Intel’s Nova Lake processors will not require new CPU cooler",
	"How TikTok turns teenage insecurity into an algorithmic rabbit hole",
	"U.K. Spy Chief Calls For AI ‘Crisis Hotlines’ With China",
	"7 states sue Meta over teen safety",
	"23andMe files for bankruptcy",
	"40 countries to sign AI treaty in Geneva",
	"OpenAI denies Martin Shkreli's unsupported claim of a P=BQP proof that could threaten RSA and Bitcoin encryption",
	"Anthropic refuses to give the UK Parliament an unredacted METR safety report",
	"Chamberlain is giving itself a permanent license to your data and may use it to train AI",
	"EU opens antitrust review of the chip merger",
	"Sonos adds iPhone home screen widgets to its iOS app",
	"TSMC breaks ground on fifth Arizona chipmaking plant",
	"新王 MiniMax M4 突袭！3T，谁说国模掉队了？",
	"又一年 App Store Awards 年度应用揭晓，我们和获奖开发者聊了聊",
	"国务院发布人工智能应用指南",
	"某实验室公布新模型评测结果",
];

describe("service pieces", () => {
	it("recognises how-tos, explainers, lists, reviews and guides", () => {
		expect(
			SERVICE_PIECES.filter((title) => !isServicePieceTitle(title))
		).toEqual([]);
	});

	it("leaves news headlines alone", () => {
		expect(NEWS.filter((title) => isServicePieceTitle(title))).toEqual([]);
	});

	it("reads titles as the feed sent them, entities included", () => {
		expect(isServicePieceTitle("Here&#8217;s how to watch the Geminids")).toBe(
			true
		);
	});
});
