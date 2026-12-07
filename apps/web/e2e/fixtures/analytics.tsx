import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
	Outlet,
	RouterProvider,
} from "@tanstack/react-router";
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { Analytics } from "../../src/components/analytics";
import Header from "../../src/components/header";
import { DisplaySettingsMenu } from "../../src/components/trends/display-settings-menu";
import { SummaryShareDialog } from "../../src/components/trends/summary-share-dialog";
import "../../src/index.css";

function Fixture() {
	const [sharing, setSharing] = useState(false);
	if (new URLSearchParams(location.search).has("transport_only")) {
		return <Analytics />;
	}
	return (
		<>
			<Analytics />
			<DisplaySettingsMenu />
			<Header
				initialGithubStats={{
					stars: 1,
					url: "https://github.com/opentrends-io/opentrends",
				}}
			/>
			<button onClick={() => setSharing(true)} type="button">
				Test share
			</button>
			{sharing && (
				<SummaryShareDialog
					entries={[]}
					imageUrls={{
						brand: "/poster.png",
						qr: "/poster.png",
						url: "/poster.png",
					}}
					onOpenChange={setSharing}
					open
					summaryWindow="today"
					topicId="ai"
					topicTitle="AI"
				/>
			)}
		</>
	);
}
const rootRoute = createRootRoute({ component: Outlet });
const localeRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/$locale",
	component: Fixture,
});
const router = createRouter({
	routeTree: rootRoute.addChildren([localeRoute]),
	history: createMemoryHistory({ initialEntries: ["/zh"] }),
});
const root = document.getElementById("root");
if (!root) {
	throw new Error("Missing fixture root");
}
createRoot(root).render(
	<StrictMode>
		<QueryClientProvider client={new QueryClient()}>
			<RouterProvider router={router} />
		</QueryClientProvider>
	</StrictMode>
);
