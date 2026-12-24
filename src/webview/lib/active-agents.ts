/**
 * How many agents are active on each issue, for cards anywhere in the
 * dashboard. A context, because cards sit several layers below the one place
 * that holds the Fleet snapshot and nothing in between uses the value.
 */
import { createContext } from 'react';

export const ActiveAgentsContext = createContext<ReadonlyMap<string, number>>(new Map());
