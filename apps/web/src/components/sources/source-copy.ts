import type { Locale } from "@/lib/i18n";

// Per-locale wording for a source's own page: the search-shaped heading, the
// meta description, the short intro and the labels. Everything is a plain
// template filled from the source's metadata, so there is no model call and
// the text is identical on the server and in the browser. One place to adjust
// the wording of a language.

export type SourceRole =
	| "author"
	| "community"
	| "hot"
	| "journal"
	| "official"
	| "press";

export type RefreshClass = "community" | "daily" | "hot" | "rss" | "slow";
export type ProviderKind = "native" | "rsshub" | "rss";

// How the page's list should be read.
export type FreshnessMode = "empty" | "fresh" | "quiet" | "ranking" | "undated";

export interface SourceCopy {
	// Descriptions: the first sentence that applies, then the extras that fit.
	description: {
		coverage: string;
		empty: string;
		fresh: string;
		freq: string;
		quiet: string;
		ranking: string;
		undated: string;
	};
	freq: Record<RefreshClass, string>;
	// "<Name> news" / "<Name> latest": longest first, so a title that does not
	// fit the length budget falls back to the next one. [0] is also the H1.
	// `headingNamed` is used when the name already says "news".
	heading: readonly [string, string, string];
	headingNamed?: readonly [string, string, string];
	headingRanking: readonly [string, string, string];
	intro: {
		language: string;
		noTopics: string;
		role: string;
		topics: string;
	};
	// Joins sentences: a space for alphabetic scripts, nothing for CJK.
	joiner: string;
	paren: (label: string) => string;
	provider: Record<ProviderKind, string>;
	roleLabel: Record<SourceRole, string>;
	// Completes "<Name> is ..." in the intro.
	roleLong: Record<SourceRole | "none", string>;
	status: {
		checked: string;
		empty: string;
		fresh: string;
		quiet: string;
		ranking: string;
		undated: string;
	};
	ui: {
		allSources: string;
		breadcrumbHome: string;
		breadcrumbSources: string;
		factChecked: string;
		factLanguage: string;
		factNewest: string;
		factType: string;
		latest: string;
		noItems: string;
		original: string;
		ranked: string;
		related: string;
		topics: string;
		visit: string;
	};
}

const EN: SourceCopy = {
	heading: [
		"{name} news: latest posts and updates",
		"{name} news: latest posts",
		"{name} news",
	],
	headingNamed: [
		"{name}: latest posts and updates",
		"{name}: latest posts",
		"{name}",
	],
	headingRanking: [
		"{name}: what is trending now",
		"{name}: trending now",
		"{name} trending",
	],
	description: {
		coverage: "Covers {topics}.",
		empty:
			"{name}{role}: no items fetched yet. OpenTrends checks it {freq} and lists new posts as they appear.",
		fresh:
			"Latest posts from {name}{role}: {count} in the last 30 days, newest on {date}.",
		freq: "Checked {freq}.",
		quiet:
			"{name}{role} has not posted since {date}. Its most recent posts are listed with their dates.",
		ranking: "What is trending on {name}{role}, as last checked on {date}.",
		undated: "Latest items from {name}{role}, as last checked on {date}.",
	},
	freq: {
		community: "every 10 minutes",
		daily: "every 12 hours",
		hot: "every 5 minutes",
		rss: "about every 30 minutes",
		slow: "about every 2 hours",
	},
	joiner: " ",
	intro: {
		language: "It publishes in {language}.",
		noTopics:
			"OpenTrends reads it {provider} and checks it {freq}; it is not part of a topic page yet.",
		role: "{name} is {role}.",
		topics:
			"OpenTrends reads it {provider} and checks it {freq}; its items feed {topics}.",
	},
	paren: (label) => ` (${label})`,
	provider: {
		native: "directly from the site",
		rss: "through its RSS feed",
		rsshub: "through RSSHub",
	},
	roleLabel: {
		author: "independent author",
		community: "community",
		hot: "trending list",
		journal: "research journal",
		official: "official source",
		press: "news outlet",
	},
	roleLong: {
		author: "an independent author's blog or newsletter",
		community: "a community site where readers submit links and discuss them",
		hot: "a trending list that ranks what is popular right now",
		journal: "a research publication or preprint feed",
		none: "a source we follow",
		official:
			"an official, first-hand source: it is published by the organization behind it",
		press:
			"a news outlet, so it reports on events rather than being their primary source",
	},
	status: {
		checked: "Last checked by OpenTrends on {date}.",
		empty: "OpenTrends has no items from this source yet.",
		fresh: "Newest post: {date}. {count} in the last 30 days.",
		quiet:
			"This source has been quiet. Its newest post we have is dated {date} ({days} days ago), so the list below shows its last posts, not recent news.",
		ranking:
			"This is a ranking, not a dated feed. The list shows the order it had when last checked on {date}.",
		undated:
			"This source does not publish dates, so items are listed in the order it gives them. Last checked on {date}.",
	},
	ui: {
		allSources: "All sources",
		breadcrumbHome: "OpenTrends",
		breadcrumbSources: "Sources",
		factChecked: "Last checked",
		factLanguage: "Language",
		factNewest: "Newest post",
		factType: "Type",
		latest: "Latest from {name}",
		noItems: "No items fetched yet.",
		original: "Original",
		ranked: "Ranking on {date}",
		related: "Related sources",
		topics: "Topics that include it",
		visit: "Open {name}",
	},
};

const ZH: SourceCopy = {
	heading: [
		"{name} 最新消息：近期文章与更新",
		"{name} 最新消息与更新",
		"{name} 最新消息",
	],
	headingRanking: [
		"{name} 实时热榜：当前热门内容",
		"{name} 实时热榜",
		"{name} 热榜",
	],
	description: {
		coverage: "覆盖：{topics}。",
		empty:
			"{name}{role}：暂未抓到条目。OpenTrends {freq}检查一次，有新内容会列出。",
		fresh: "{name}{role}最新文章：近 30 天 {count} 篇，最新发布于 {date}。",
		freq: "{freq}检查一次。",
		quiet: "{name}{role}自 {date} 起没有新发布，列出它最近的文章及日期。",
		ranking: "{name}{role}当前热门内容，最近检查于 {date}。",
		undated: "{name}{role}的最新条目，最近检查于 {date}。",
	},
	freq: {
		community: "每 10 分钟",
		daily: "每 12 小时",
		hot: "每 5 分钟",
		rss: "约每 30 分钟",
		slow: "约每 2 小时",
	},
	joiner: "",
	intro: {
		language: "内容语言：{language}。",
		noTopics: "OpenTrends {provider}，{freq}检查一次，目前还没有归入板块。",
		role: "{name}是{role}。",
		topics: "OpenTrends {provider}，{freq}检查一次，内容进入：{topics}。",
	},
	paren: (label) => `（${label}）`,
	provider: {
		native: "直接从站点读取",
		rss: "通过它的 RSS 读取",
		rsshub: "通过 RSSHub 读取",
	},
	roleLabel: {
		author: "独立作者",
		community: "社区",
		hot: "热榜",
		journal: "研究期刊",
		official: "官方信源",
		press: "媒体",
	},
	roleLong: {
		author: "独立作者的博客或通讯",
		community: "由读者提交并讨论链接的社区站点",
		hot: "按当前热度排序的榜单",
		journal: "研究论文或预印本来源",
		none: "我们关注的信源",
		official: "官方一手信源，由背后的机构自己发布",
		press: "媒体，报道事件，但不是事件的一手来源",
	},
	status: {
		checked: "OpenTrends 最近一次检查：{date}。",
		empty: "OpenTrends 暂时还没有这个信源的条目。",
		fresh: "最新发布：{date}，近 30 天 {count} 篇。",
		quiet:
			"这个信源近期没有更新：我们看到的最新一篇发布于 {date}（{days} 天前），下面列出的是它最近的文章，不是最新动态。",
		ranking:
			"这是榜单，不是带日期的订阅源。下面是 {date} 最近一次检查时的排序。",
		undated:
			"这个信源不提供发布日期，条目按它给出的顺序排列。最近检查于 {date}。",
	},
	ui: {
		allSources: "全部信源",
		breadcrumbHome: "OpenTrends",
		breadcrumbSources: "信源",
		factChecked: "最近检查",
		factLanguage: "语言",
		factNewest: "最新发布",
		factType: "类型",
		latest: "{name} 最新内容",
		noItems: "还没有抓到条目。",
		original: "原标题",
		ranked: "{date} 的榜单",
		related: "相关信源",
		topics: "收录它的板块",
		visit: "打开 {name}",
	},
};

const ZH_HANT: SourceCopy = {
	heading: [
		"{name} 最新消息：近期文章與更新",
		"{name} 最新消息與更新",
		"{name} 最新消息",
	],
	headingRanking: [
		"{name} 即時熱榜：目前熱門內容",
		"{name} 即時熱榜",
		"{name} 熱榜",
	],
	description: {
		coverage: "涵蓋：{topics}。",
		empty:
			"{name}{role}：尚未抓到條目。OpenTrends {freq}檢查一次，有新內容會列出。",
		fresh: "{name}{role}最新文章：近 30 天 {count} 篇，最新發布於 {date}。",
		freq: "{freq}檢查一次。",
		quiet: "{name}{role}自 {date} 起沒有新發布，列出它最近的文章及日期。",
		ranking: "{name}{role}目前熱門內容，最近檢查於 {date}。",
		undated: "{name}{role}的最新條目，最近檢查於 {date}。",
	},
	freq: {
		community: "每 10 分鐘",
		daily: "每 12 小時",
		hot: "每 5 分鐘",
		rss: "約每 30 分鐘",
		slow: "約每 2 小時",
	},
	joiner: "",
	intro: {
		language: "內容語言：{language}。",
		noTopics: "OpenTrends {provider}，{freq}檢查一次，目前還沒有歸入板塊。",
		role: "{name}是{role}。",
		topics: "OpenTrends {provider}，{freq}檢查一次，內容進入：{topics}。",
	},
	paren: (label) => `（${label}）`,
	provider: {
		native: "直接從站點讀取",
		rss: "透過它的 RSS 讀取",
		rsshub: "透過 RSSHub 讀取",
	},
	roleLabel: {
		author: "獨立作者",
		community: "社群",
		hot: "熱榜",
		journal: "研究期刊",
		official: "官方信源",
		press: "媒體",
	},
	roleLong: {
		author: "獨立作者的部落格或電子報",
		community: "由讀者提交並討論連結的社群站點",
		hot: "依目前熱度排序的榜單",
		journal: "研究論文或預印本來源",
		none: "我們關注的信源",
		official: "官方一手信源，由背後的機構自己發布",
		press: "媒體，報導事件，但不是事件的一手來源",
	},
	status: {
		checked: "OpenTrends 最近一次檢查：{date}。",
		empty: "OpenTrends 暫時還沒有這個信源的條目。",
		fresh: "最新發布：{date}，近 30 天 {count} 篇。",
		quiet:
			"這個信源近期沒有更新：我們看到的最新一篇發布於 {date}（{days} 天前），下面列出的是它最近的文章，不是最新動態。",
		ranking:
			"這是榜單，不是帶日期的訂閱源。下面是 {date} 最近一次檢查時的排序。",
		undated:
			"這個信源不提供發布日期，條目依它給出的順序排列。最近檢查於 {date}。",
	},
	ui: {
		allSources: "全部信源",
		breadcrumbHome: "OpenTrends",
		breadcrumbSources: "信源",
		factChecked: "最近檢查",
		factLanguage: "語言",
		factNewest: "最新發布",
		factType: "類型",
		latest: "{name} 最新內容",
		noItems: "還沒有抓到條目。",
		original: "原標題",
		ranked: "{date} 的榜單",
		related: "相關信源",
		topics: "收錄它的板塊",
		visit: "開啟 {name}",
	},
};

const RU: SourceCopy = {
	heading: [
		"{name}: последние публикации и новости",
		"{name}: свежие публикации",
		"{name}: новости",
	],
	headingRanking: [
		"{name}: что в тренде сейчас",
		"{name}: тренды",
		"{name}: тренды",
	],
	description: {
		coverage: "Темы: {topics}.",
		empty:
			"{name}{role}: пока нет материалов. OpenTrends проверяет источник {freq} и покажет новые публикации.",
		fresh:
			"Последние публикации {name}{role}: {count} за 30 дней, самая свежая от {date}.",
		freq: "Проверка: {freq}.",
		quiet:
			"{name}{role} не публиковал с {date}. Ниже его последние публикации с датами.",
		ranking: "Что в тренде на {name}{role}, по проверке от {date}.",
		undated: "Последние материалы {name}{role} по проверке от {date}.",
	},
	freq: {
		community: "каждые 10 минут",
		daily: "каждые 12 часов",
		hot: "каждые 5 минут",
		rss: "примерно раз в 30 минут",
		slow: "примерно раз в 2 часа",
	},
	joiner: " ",
	intro: {
		language: "Язык публикаций: {language}.",
		noTopics:
			"OpenTrends читает его {provider} и проверяет {freq}; пока он не входит ни в один раздел.",
		role: "{name} — это {role}.",
		topics:
			"OpenTrends читает его {provider} и проверяет {freq}; его материалы попадают в разделы: {topics}.",
	},
	paren: (label) => ` (${label})`,
	provider: {
		native: "напрямую с сайта",
		rss: "через RSS-ленту",
		rsshub: "через RSSHub",
	},
	roleLabel: {
		author: "авторский блог",
		community: "сообщество",
		hot: "список трендов",
		journal: "научный источник",
		official: "официальный источник",
		press: "СМИ",
	},
	roleLong: {
		author: "блог или рассылка независимого автора",
		community: "сообщество, где читатели сами публикуют ссылки и обсуждают их",
		hot: "список трендов, ранжирующий то, что популярно прямо сейчас",
		journal: "научная публикация или лента препринтов",
		none: "источник, за которым мы следим",
		official:
			"официальный источник из первых рук: его публикует сама организация",
		press:
			"СМИ, которое пересказывает события, а не является их первоисточником",
	},
	status: {
		checked: "Последняя проверка OpenTrends: {date}.",
		empty: "У OpenTrends пока нет материалов из этого источника.",
		fresh: "Последняя публикация: {date}. За 30 дней: {count}.",
		quiet:
			"Источник давно молчит. Самая свежая публикация, которую мы видим, от {date} ({days} дн. назад), поэтому ниже его последние материалы, а не свежие новости.",
		ranking:
			"Это рейтинг, а не лента с датами. Ниже порядок на момент последней проверки {date}.",
		undated:
			"Источник не указывает даты, поэтому материалы идут в том порядке, в каком он их отдаёт. Последняя проверка: {date}.",
	},
	ui: {
		allSources: "Все источники",
		breadcrumbHome: "OpenTrends",
		breadcrumbSources: "Источники",
		factChecked: "Последняя проверка",
		factLanguage: "Язык",
		factNewest: "Последняя публикация",
		factType: "Тип",
		latest: "Последнее от {name}",
		noItems: "Материалов пока нет.",
		original: "Оригинал",
		ranked: "Рейтинг на {date}",
		related: "Похожие источники",
		topics: "Разделы, куда он входит",
		visit: "Открыть {name}",
	},
};

const FR: SourceCopy = {
	heading: [
		"{name} : dernières publications et actualités",
		"{name} : dernières publications",
		"{name} : actualités",
	],
	headingRanking: [
		"{name} : les tendances du moment",
		"{name} : tendances",
		"{name} : tendances",
	],
	description: {
		coverage: "Sujets : {topics}.",
		empty:
			"{name}{role} : aucun élément récupéré pour l'instant. OpenTrends le consulte {freq} et affiche les nouveautés.",
		fresh:
			"Dernières publications de {name}{role} : {count} en 30 jours, la plus récente le {date}.",
		freq: "Consulté {freq}.",
		quiet:
			"{name}{role} n'a rien publié depuis le {date}. Ses dernières publications sont listées avec leur date.",
		ranking: "Les tendances de {name}{role}, relevées le {date}.",
		undated: "Derniers éléments de {name}{role}, relevés le {date}.",
	},
	freq: {
		community: "toutes les 10 minutes",
		daily: "toutes les 12 heures",
		hot: "toutes les 5 minutes",
		rss: "environ toutes les 30 minutes",
		slow: "environ toutes les 2 heures",
	},
	joiner: " ",
	intro: {
		language: "Langue de publication : {language}.",
		noTopics:
			"OpenTrends le lit {provider} et le consulte {freq} ; il n'est pas encore rattaché à une page thématique.",
		role: "{name} est {role}.",
		topics:
			"OpenTrends le lit {provider} et le consulte {freq} ; ses éléments alimentent : {topics}.",
	},
	paren: (label) => ` (${label})`,
	provider: {
		native: "directement sur le site",
		rss: "via son flux RSS",
		rsshub: "via RSSHub",
	},
	roleLabel: {
		author: "auteur indépendant",
		community: "communauté",
		hot: "classement des tendances",
		journal: "revue de recherche",
		official: "source officielle",
		press: "média",
	},
	roleLong: {
		author: "le blog ou la newsletter d'un auteur indépendant",
		community:
			"un site communautaire où les lecteurs proposent des liens et en discutent",
		hot: "un classement des sujets populaires du moment",
		journal: "une publication de recherche ou un flux de prépublications",
		none: "une source que nous suivons",
		official:
			"une source officielle de première main, publiée par l'organisation elle-même",
		press:
			"un média : il relate les événements sans en être la source première",
	},
	status: {
		checked: "Dernière vérification par OpenTrends : {date}.",
		empty: "OpenTrends n'a pas encore d'éléments de cette source.",
		fresh: "Publication la plus récente : {date}. {count} en 30 jours.",
		quiet:
			"Cette source est restée silencieuse. Sa dernière publication connue date du {date} (il y a {days} jours) : la liste ci-dessous montre ses dernières publications, pas l'actualité récente.",
		ranking:
			"Il s'agit d'un classement, pas d'un flux daté. La liste reprend l'ordre constaté le {date}.",
		undated:
			"Cette source n'indique pas de dates : les éléments suivent l'ordre qu'elle fournit. Dernière vérification le {date}.",
	},
	ui: {
		allSources: "Toutes les sources",
		breadcrumbHome: "OpenTrends",
		breadcrumbSources: "Sources",
		factChecked: "Dernière vérification",
		factLanguage: "Langue",
		factNewest: "Dernière publication",
		factType: "Type",
		latest: "Dernières publications de {name}",
		noItems: "Aucun élément pour l'instant.",
		original: "Titre d'origine",
		ranked: "Classement du {date}",
		related: "Sources liées",
		topics: "Thèmes qui l'incluent",
		visit: "Ouvrir {name}",
	},
};

const ES: SourceCopy = {
	heading: [
		"{name}: últimas publicaciones y novedades",
		"{name}: últimas publicaciones",
		"{name}: noticias",
	],
	headingRanking: [
		"{name}: lo que es tendencia ahora",
		"{name}: tendencias",
		"{name}: tendencias",
	],
	description: {
		coverage: "Temas: {topics}.",
		empty:
			"{name}{role}: aún no hay elementos. OpenTrends lo revisa {freq} y muestra lo nuevo.",
		fresh:
			"Últimas publicaciones de {name}{role}: {count} en 30 días, la más reciente del {date}.",
		freq: "Revisado {freq}.",
		quiet:
			"{name}{role} no publica desde el {date}. Se listan sus últimas publicaciones con fecha.",
		ranking: "Tendencias de {name}{role}, según la revisión del {date}.",
		undated: "Últimos elementos de {name}{role}, según la revisión del {date}.",
	},
	freq: {
		community: "cada 10 minutos",
		daily: "cada 12 horas",
		hot: "cada 5 minutos",
		rss: "aproximadamente cada 30 minutos",
		slow: "aproximadamente cada 2 horas",
	},
	joiner: " ",
	intro: {
		language: "Publica en {language}.",
		noTopics:
			"OpenTrends lo lee {provider} y lo revisa {freq}; todavía no forma parte de ninguna página temática.",
		role: "{name} es {role}.",
		topics:
			"OpenTrends lo lee {provider} y lo revisa {freq}; sus elementos alimentan: {topics}.",
	},
	paren: (label) => ` (${label})`,
	provider: {
		native: "directamente desde el sitio",
		rss: "a través de su feed RSS",
		rsshub: "a través de RSSHub",
	},
	roleLabel: {
		author: "autor independiente",
		community: "comunidad",
		hot: "lista de tendencias",
		journal: "publicación científica",
		official: "fuente oficial",
		press: "medio de comunicación",
	},
	roleLong: {
		author: "el blog o boletín de un autor independiente",
		community:
			"un sitio comunitario donde los lectores envían enlaces y los comentan",
		hot: "una lista que ordena lo más popular del momento",
		journal: "una publicación científica o un feed de preprints",
		none: "una fuente que seguimos",
		official:
			"una fuente oficial de primera mano: la publica la propia organización",
		press:
			"un medio de comunicación: cuenta lo ocurrido sin ser la fuente primaria",
	},
	status: {
		checked: "Última revisión de OpenTrends: {date}.",
		empty: "OpenTrends aún no tiene elementos de esta fuente.",
		fresh: "Publicación más reciente: {date}. {count} en 30 días.",
		quiet:
			"Esta fuente está inactiva. Su publicación más reciente es del {date} (hace {days} días), así que la lista muestra sus últimas publicaciones, no noticias recientes.",
		ranking:
			"Es una clasificación, no un feed con fechas. La lista muestra el orden de la última revisión, el {date}.",
		undated:
			"Esta fuente no indica fechas, así que los elementos van en el orden que ofrece. Última revisión: {date}.",
	},
	ui: {
		allSources: "Todas las fuentes",
		breadcrumbHome: "OpenTrends",
		breadcrumbSources: "Fuentes",
		factChecked: "Última revisión",
		factLanguage: "Idioma",
		factNewest: "Publicación más reciente",
		factType: "Tipo",
		latest: "Lo último de {name}",
		noItems: "Todavía no hay elementos.",
		original: "Original",
		ranked: "Clasificación del {date}",
		related: "Fuentes relacionadas",
		topics: "Temas que la incluyen",
		visit: "Abrir {name}",
	},
};

const DE: SourceCopy = {
	heading: [
		"{name}: aktuelle Beiträge und Neuigkeiten",
		"{name}: aktuelle Beiträge",
		"{name}: News",
	],
	headingRanking: [
		"{name}: was gerade im Trend liegt",
		"{name}: Trends",
		"{name}: Trends",
	],
	description: {
		coverage: "Themen: {topics}.",
		empty:
			"{name}{role}: noch keine Einträge. OpenTrends prüft die Quelle {freq} und zeigt Neues an.",
		fresh:
			"Aktuelle Beiträge von {name}{role}: {count} in 30 Tagen, der neueste vom {date}.",
		freq: "Geprüft {freq}.",
		quiet:
			"{name}{role} hat seit dem {date} nichts veröffentlicht. Die letzten Beiträge stehen mit Datum unten.",
		ranking:
			"Was auf {name}{role} im Trend liegt, Stand der Prüfung vom {date}.",
		undated: "Neueste Einträge von {name}{role}, Stand der Prüfung vom {date}.",
	},
	freq: {
		community: "alle 10 Minuten",
		daily: "alle 12 Stunden",
		hot: "alle 5 Minuten",
		rss: "etwa alle 30 Minuten",
		slow: "etwa alle 2 Stunden",
	},
	joiner: " ",
	intro: {
		language: "Sie veröffentlicht auf {language}.",
		noTopics:
			"OpenTrends liest sie {provider} und prüft sie {freq}; sie gehört noch zu keiner Themenseite.",
		role: "{name} ist {role}.",
		topics:
			"OpenTrends liest sie {provider} und prüft sie {freq}; ihre Einträge fließen in diese Themen ein: {topics}.",
	},
	paren: (label) => ` (${label})`,
	provider: {
		native: "direkt von der Website",
		rss: "über den RSS-Feed",
		rsshub: "über RSSHub",
	},
	roleLabel: {
		author: "unabhängiger Autor",
		community: "Community",
		hot: "Trendliste",
		journal: "Forschungsquelle",
		official: "offizielle Quelle",
		press: "Medium",
	},
	roleLong: {
		author: "der Blog oder Newsletter eines unabhängigen Autors",
		community:
			"eine Community-Seite, auf der Leser Links einreichen und diskutieren",
		hot: "eine Liste, die ordnet, was gerade beliebt ist",
		journal: "eine Forschungspublikation oder ein Preprint-Feed",
		none: "eine Quelle, der wir folgen",
		official:
			"eine offizielle Quelle aus erster Hand: Sie wird von der Organisation selbst veröffentlicht",
		press:
			"ein Medium: Es berichtet über Ereignisse, ist aber nicht deren Primärquelle",
	},
	status: {
		checked: "Zuletzt von OpenTrends geprüft am {date}.",
		empty: "OpenTrends hat von dieser Quelle noch keine Einträge.",
		fresh: "Neuester Beitrag: {date}. {count} in 30 Tagen.",
		quiet:
			"Diese Quelle ist ruhig geworden. Ihr neuester bekannter Beitrag stammt vom {date} (vor {days} Tagen); die Liste zeigt daher ihre letzten Beiträge, keine aktuellen Nachrichten.",
		ranking:
			"Dies ist ein Ranking, kein Feed mit Datum. Die Liste zeigt die Reihenfolge bei der letzten Prüfung am {date}.",
		undated:
			"Diese Quelle nennt keine Daten; die Einträge stehen in der Reihenfolge, die sie liefert. Zuletzt geprüft am {date}.",
	},
	ui: {
		allSources: "Alle Quellen",
		breadcrumbHome: "OpenTrends",
		breadcrumbSources: "Quellen",
		factChecked: "Zuletzt geprüft",
		factLanguage: "Sprache",
		factNewest: "Neuester Beitrag",
		factType: "Art",
		latest: "Neu von {name}",
		noItems: "Noch keine Einträge.",
		original: "Original",
		ranked: "Ranking vom {date}",
		related: "Verwandte Quellen",
		topics: "Themen, die sie enthalten",
		visit: "{name} öffnen",
	},
};

const PT: SourceCopy = {
	heading: [
		"{name}: últimas publicações e novidades",
		"{name}: últimas publicações",
		"{name}: notícias",
	],
	headingRanking: [
		"{name}: o que está em alta agora",
		"{name}: em alta",
		"{name}: em alta",
	],
	description: {
		coverage: "Temas: {topics}.",
		empty:
			"{name}{role}: ainda sem itens. O OpenTrends verifica a fonte {freq} e mostra as novidades.",
		fresh:
			"Últimas publicações de {name}{role}: {count} em 30 dias, a mais recente em {date}.",
		freq: "Verificada {freq}.",
		quiet:
			"{name}{role} não publica desde {date}. As publicações mais recentes aparecem com data.",
		ranking: "O que está em alta em {name}{role}, na verificação de {date}.",
		undated: "Itens mais recentes de {name}{role}, na verificação de {date}.",
	},
	freq: {
		community: "a cada 10 minutos",
		daily: "a cada 12 horas",
		hot: "a cada 5 minutos",
		rss: "cerca de a cada 30 minutos",
		slow: "cerca de a cada 2 horas",
	},
	joiner: " ",
	intro: {
		language: "Publica em {language}.",
		noTopics:
			"O OpenTrends a lê {provider} e a verifica {freq}; ainda não faz parte de nenhuma página de tema.",
		role: "{name} é {role}.",
		topics:
			"O OpenTrends a lê {provider} e a verifica {freq}; seus itens alimentam: {topics}.",
	},
	paren: (label) => ` (${label})`,
	provider: {
		native: "diretamente do site",
		rss: "pelo feed RSS",
		rsshub: "pelo RSSHub",
	},
	roleLabel: {
		author: "autor independente",
		community: "comunidade",
		hot: "lista de tendências",
		journal: "publicação científica",
		official: "fonte oficial",
		press: "veículo de imprensa",
	},
	roleLong: {
		author: "o blog ou a newsletter de um autor independente",
		community:
			"um site de comunidade onde os leitores enviam links e os discutem",
		hot: "uma lista que ordena o que está popular agora",
		journal: "uma publicação científica ou um feed de preprints",
		none: "uma fonte que acompanhamos",
		official:
			"uma fonte oficial de primeira mão: é publicada pela própria organização",
		press:
			"um veículo de imprensa: relata os fatos sem ser a fonte primária deles",
	},
	status: {
		checked: "Última verificação do OpenTrends: {date}.",
		empty: "O OpenTrends ainda não tem itens desta fonte.",
		fresh: "Publicação mais recente: {date}. {count} em 30 dias.",
		quiet:
			"Esta fonte está parada. A publicação mais recente que temos é de {date} (há {days} dias); a lista abaixo mostra as últimas publicações, não notícias recentes.",
		ranking:
			"Isto é um ranking, não um feed com datas. A lista mostra a ordem da última verificação, em {date}.",
		undated:
			"Esta fonte não informa datas, então os itens seguem a ordem que ela fornece. Última verificação: {date}.",
	},
	ui: {
		allSources: "Todas as fontes",
		breadcrumbHome: "OpenTrends",
		breadcrumbSources: "Fontes",
		factChecked: "Última verificação",
		factLanguage: "Idioma",
		factNewest: "Publicação mais recente",
		factType: "Tipo",
		latest: "Últimas de {name}",
		noItems: "Ainda sem itens.",
		original: "Original",
		ranked: "Ranking de {date}",
		related: "Fontes relacionadas",
		topics: "Temas que a incluem",
		visit: "Abrir {name}",
	},
};

const COPY: Record<Locale, SourceCopy> = {
	"de-DE": DE,
	en: EN,
	"es-ES": ES,
	"fr-FR": FR,
	"pt-BR": PT,
	ru: RU,
	zh: ZH,
	"zh-Hant": ZH_HANT,
};

export function sourceCopy(locale: Locale): SourceCopy {
	return COPY[locale] ?? EN;
}

const PLACEHOLDER_RE = /\{(\w+)\}/g;

export function fill(
	template: string,
	values: Record<string, string | number>
): string {
	return template.replace(PLACEHOLDER_RE, (match, key: string) =>
		key in values ? String(values[key]) : match
	);
}
