import { schema } from "@opentrends/db";
import { type SQL, sql } from "drizzle-orm";

import { getEventEligibleSourceIds } from "../config/sources";

const { trendEvent } = schema;

// Only events led by a source that is still merged into stories: a stored
// event whose source has since left the list stays hidden until the next
// rebuild removes it. The ids travel as one JSON array, because there are
// more event sources than the 100 parameters D1 binds per statement.
export function primarySourceIsEventSource(): SQL {
	return sql`${trendEvent.primarySourceId} IN (SELECT value FROM json_each(${JSON.stringify(getEventEligibleSourceIds())}))`;
}
