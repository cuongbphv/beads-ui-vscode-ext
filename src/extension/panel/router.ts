/**
 * Translates RPC requests from the webview into `bd` calls.
 *
 * This is the only place that maps a method name onto queries/mutations; the
 * webview never sees an argv, and the host never trusts a method it does not
 * recognise.
 */
import * as vscode from 'vscode';

import type { TranscriptBackfill, TranscriptBlock, TranscriptPage } from '../../shared/fleet';
import {
  type AgentProvider,
  MUTATING_METHODS,
  type RpcMethodName,
  type RpcRequest,
  type RpcResponse,
} from '../../shared/protocol';
import type { Handoff } from '../../shared/handoff';
import { toPriority, type BdUpdateStatus } from '../../shared/types';
import { BdError } from '../bd/BdService';
import type { BeadsStore } from '../store';
import { toRpcError } from '../store';
import {
  narrowAddDependencyParams,
  narrowCreateParams,
  narrowDeferParams,
  narrowDependencyParams,
  narrowLabelParams,
  narrowReopenParams,
  narrowResolveGateParams,
  narrowUpdateTextParams,
  requireAgentProvider,
  requireDueDate,
  requireHandoffFile,
  requireTargetId,
  requireTranscriptBlockIndex,
  requireTranscriptOffset,
  requireTranscriptSourceKey,
} from './param-validation';

export interface RouterHost {
  /** Called after a mutation so every view can repaint. */
  revealBead(id: string): void;
  /** The bd in use and whether a newer one is out (`getBdUpdate`). */
  bdUpdateStatus(): Promise<BdUpdateStatus>;
  /** Confirm with the user, then update bd in a terminal (`updateBd`). */
  updateBd(): Promise<void>;
  /** The handoff files of this workspace (`listHandoffs`). */
  listHandoffs(): Promise<Handoff[]>;
  /** Open one of them in an editor (`openHandoff`). */
  openHandoff(file: string): Promise<void>;
  /** Open a terminal with the agent's command for one issue typed in (`startAgent`). */
  startAgent(id: string, agent: AgentProvider): void;
  /** Start forwarding `fleetChanged` to this webview session (`subscribeFleet`). */
  fleetSubscribe(worktrees?: boolean): void;
  /** Stop forwarding `fleetChanged` to this webview session (`unsubscribeFleet`). */
  fleetUnsubscribe(): void;
  /**
   * Start following one transcript target (`subscribeTranscript`). Resolves
   * with the initial backfill; rejects (e.g. an unknown target, or the
   * containment guard refusing a resolved path) surface as a normal
   * `RpcError` to the webview.
   */
  transcriptSubscribe(targetId: string): Promise<TranscriptBackfill>;
  transcriptPage(targetId: string, beforeOffset: number): Promise<TranscriptPage>;
  transcriptBlock(targetId: string, sourceKey: string, blockIndex: number): Promise<TranscriptBlock>;
  /** Stop following a transcript target (`unsubscribeTranscript`). */
  transcriptUnsubscribe(targetId: string): void;
}

export async function handleRequest(
  store: BeadsStore,
  host: RouterHost,
  request: RpcRequest,
): Promise<RpcResponse> {
  try {
    const data = await dispatch(store, host, request);
    return { kind: 'response', id: request.id, ok: true, data } as RpcResponse;
  } catch (error) {
    return { kind: 'response', id: request.id, ok: false, error: toRpcError(error) };
  }
}

/** True when the method changed data and the store should refetch. */
export function isMutation(method: string): boolean {
  return MUTATING_METHODS.has(method as RpcMethodName);
}

async function dispatch(store: BeadsStore, host: RouterHost, request: RpcRequest): Promise<unknown> {
  const { queries, mutations } = store;
  // The webview is our own code, but it is still a separate trust boundary:
  // every param is narrowed before it reaches an argv.
  const params = (request.params ?? {}) as Record<string, unknown>;
  const id = () => requireString(params.id, 'id');

  switch (request.method) {
    case 'getSnapshot': {
      const state = await store.refresh();
      // Never answer a failed refresh with the previous snapshot: the webview
      // would take it as fresh and clear the error it is showing.
      if (state.error) throw new BdError(state.error);
      if (!state.snapshot) throw new Error('No snapshot available.');
      return state.snapshot;
    }

    case 'listBeads':
      return queries.list(params);

    case 'showBead':
      return queries.show(id(), params.includeComments === true);

    case 'listChildren':
      return queries.children(requireString(params.parentId, 'parentId'));

    case 'getHistory': {
      const rawLimit = params.limit;
      const limit =
        typeof rawLimit === 'number' && Number.isFinite(rawLimit) && rawLimit > 0
          ? Math.floor(rawLimit)
          : undefined;
      return limit === undefined ? queries.history(id()) : queries.history(id(), limit);
    }

    case 'setStatus':
      await mutations.setStatus(id(), requireString(params.status, 'status'), requireString(params.observedStatus, 'observedStatus'));
      return { ok: true };

    case 'setPriority':
      await mutations.setPriority(id(), toPriority(Number(params.priority)));
      return { ok: true };

    case 'setAssignee':
      await mutations.setAssignee(id(), String(params.assignee ?? ''), requireStringAllowEmpty(params.observedAssignee, 'observedAssignee'));
      return { ok: true };

    case 'claimBead':
      await mutations.claim(id());
      return { ok: true };

    case 'closeBead':
      await mutations.close(id(), typeof params.reason === 'string' ? params.reason : undefined);
      return { ok: true };

    case 'setDue':
      // An empty string is meaningful here — it clears the due date — so this
      // deliberately does not go through requireString. requireDueDate still
      // narrows the value: only YYYY-MM-DD or '' reaches the bd argv.
      await mutations.setDue(id(), requireDueDate(params.date, 'date'));
      return { ok: true };

    case 'setEstimate': {
      const minutes = Number(params.minutes);
      if (!Number.isFinite(minutes) || minutes <= 0) {
        throw new Error('Missing required parameter "minutes".');
      }
      await mutations.setEstimate(id(), minutes);
      return { ok: true };
    }

    case 'revealBead':
      host.revealBead(id());
      return { ok: true };

    case 'getBdUpdate':
      return host.bdUpdateStatus();

    case 'updateBd':
      await host.updateBd();
      return { ok: true };

    case 'listHandoffs':
      return host.listHandoffs();

    case 'openHandoff':
      await host.openHandoff(requireHandoffFile(params.file, 'file'));
      return { ok: true };

    case 'startAgent':
      host.startAgent(id(), requireAgentProvider(params.agent));
      return { ok: true };

    case 'copyText':
      await vscode.env.clipboard.writeText(String(params.text ?? ''));
      return { ok: true };

    case 'addComment':
      await mutations.comment(id(), requireString(params.text, 'text'));
      return { ok: true };

    case 'appendNotes':
      await mutations.appendNotes(id(), requireString(params.text, 'text'));
      return { ok: true };

    case 'updateText': {
      // narrowUpdateTextParams throws before any argv is built when the
      // field is outside the allowlist, the id is blank, or an empty text
      // reaches the one field (title) that must not accept one.
      const narrowed = narrowUpdateTextParams(params);
      await mutations.updateText(narrowed.id, narrowed.field, narrowed.text, narrowed.observedText);
      return { ok: true };
    }

    case 'createBead':
      // narrowCreateParams throws before any argv is built when the shape is
      // wrong; vocabulary values (type/priority/status) pass through and the
      // bd CLI stays the authority on whether they exist.
      return mutations.create(narrowCreateParams(params));

    case 'addDependency': {
      // narrowAddDependencyParams throws before any argv is built when id or
      // dependsOn is blank, they are equal (a self-edge), or type is outside
      // DEP_TYPES. A cycle bd itself refuses to create is not special-cased
      // here — it surfaces as a normal RpcError toast.
      const narrowed = narrowAddDependencyParams(params);
      await mutations.addDependency(narrowed.id, narrowed.dependsOn, narrowed.type);
      return { ok: true };
    }

    case 'removeDependency': {
      // Same self-edge guard as addDependency; bd dep remove takes no --type
      // flag, so there is nothing else to narrow here.
      const narrowed = narrowDependencyParams(params);
      await mutations.removeDependency(narrowed.id, narrowed.dependsOn);
      return { ok: true };
    }

    case 'addLabel': {
      // narrowLabelParams throws before any argv is built when id or label
      // is blank. Labels are user-defined, so there is no allowlist to check
      // label against.
      const narrowed = narrowLabelParams(params);
      await mutations.addLabel(narrowed.id, narrowed.label);
      return { ok: true };
    }

    case 'removeLabel': {
      // Same narrowing as addLabel.
      const narrowed = narrowLabelParams(params);
      await mutations.removeLabel(narrowed.id, narrowed.label);
      return { ok: true };
    }

    case 'deferBead': {
      // narrowDeferParams throws before any argv is built when id is blank;
      // until/reason pass through as free-form optional strings — until is
      // NOT a YYYY-MM-DD date (bd's --until takes relative expressions like
      // "tomorrow"/"+1h"), so this deliberately does not reuse requireDueDate.
      const narrowed = narrowDeferParams(params);
      await mutations.defer(narrowed.id, narrowed.until, narrowed.reason);
      return { ok: true };
    }

    case 'undeferBead':
      // bd undefer takes no flags beyond the target id — nothing else to narrow.
      await mutations.undefer(id());
      return { ok: true };

    case 'reopenBead': {
      // narrowReopenParams throws before any argv is built when id is blank;
      // reason is an optional free-form string, same shape as close's reason.
      const narrowed = narrowReopenParams(params);
      await mutations.reopen(narrowed.id, narrowed.reason);
      return { ok: true };
    }

    case 'subscribeFleet':
      host.fleetSubscribe(params.worktrees !== false);
      return { ok: true };

    case 'unsubscribeFleet':
      host.fleetUnsubscribe();
      return { ok: true };

    case 'subscribeTranscript':
      return host.transcriptSubscribe(requireTargetId(params.targetId, 'targetId'));

    case 'getTranscriptPage':
      return host.transcriptPage(
        requireTargetId(params.targetId, 'targetId'),
        requireTranscriptOffset(params.beforeOffset),
      );

    case 'getTranscriptBlock':
      return host.transcriptBlock(
        requireTargetId(params.targetId, 'targetId'),
        requireTranscriptSourceKey(params.sourceKey),
        requireTranscriptBlockIndex(params.blockIndex),
      );

    case 'unsubscribeTranscript':
      host.transcriptUnsubscribe(requireTargetId(params.targetId, 'targetId'));
      return { ok: true };

    case 'getMolSnapshot':
      return queries.molSnapshot();

    case 'showMolecule':
      return queries.showMolecule(id());

    case 'resolveGate': {
      // narrowResolveGateParams throws before any argv is built when id is
      // blank; reason is an optional free-form string, same shape as
      // reopenBead's. The webview only ever sends this for a human-type
      // gate (see the doc comment on RpcMethods.resolveGate) but the router
      // does not re-check await_type here — bd's own `gate resolve` does
      // not distinguish gate types either, so there is nothing to narrow
      // against beyond the id/reason shape.
      const narrowed = narrowResolveGateParams(params);
      await mutations.resolveGate(narrowed.id, narrowed.reason);
      return { ok: true };
    }

    case 'getSyncStatus':
      // Read-only: reports what `bd dolt status` says and nothing more. Never
      // runs `bd dolt push`/`bd dolt pull` — see queries.doltStatus.
      return queries.doltStatus();

    case 'getHealthReport': {
      // Read-only fan-out (stale/orphans/lint/dep cycles) — see
      // queries.healthReport for why `bd preflight`/`bd doctor` are excluded.
      // Only a positive finite staleDays reaches the argv; anything else
      // falls back to BdQueries' own default.
      const rawStaleDays = params.staleDays;
      const staleDays =
        typeof rawStaleDays === 'number' && Number.isFinite(rawStaleDays) && rawStaleDays > 0
          ? Math.floor(rawStaleDays)
          : undefined;
      return staleDays === undefined ? queries.healthReport() : queries.healthReport(staleDays);
    }

    case 'searchBeads': {
      // Read-only fallback for a truncated workspace — see queries.search.
      // Only a positive finite limit reaches the argv; anything else falls
      // back to BdQueries' own default (50, matching bd's own default).
      const rawLimit = params.limit;
      const limit =
        typeof rawLimit === 'number' && Number.isFinite(rawLimit) && rawLimit > 0
          ? Math.floor(rawLimit)
          : undefined;
      const text = requireString(params.text, 'text');
      return limit === undefined ? queries.search(text) : queries.search(text, limit);
    }

    default:
      throw new Error(`Unknown RPC method: ${String(request.method)}`);
  }
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`Missing required parameter "${field}".`);
  }
  return value;
}

function requireStringAllowEmpty(value: unknown, field: string): string {
  if (typeof value !== 'string') throw new Error(`Missing required parameter "${field}".`);
  return value;
}
