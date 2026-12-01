#!/usr/bin/env python3
"""
activity_log.py — Query Axiom logs and summarize key PAX activity.

Aggregates signup, check-in-page-view, checkin, dashboard-view, bonus, nag-email, onEdit cache
refresh, and legacy GAS-to-static redirect events into human-readable summaries, ordered
chronologically. Field names match the actual GasLogger event payloads (see
script/dashboardWebapp.js, script/signupWebapp.js, script/nag.js, script/WebApp.js,
script/TrackerEditTrigger.js) — not guessed names.

Viewing the check-in page, logging a checkin, and viewing the dashboard are each their own
activity, but a PAX typically does all three back-to-back in one sitting. Activities that
belong to the check-in flow (view page / checkin / bonus add / view dashboard) for the same
PAX within SESSION_GAP_SECONDS of each other are collapsed onto a single [SESSION] line rather
than printed as separate, disconnected events. Signup and nag-email activity are never merged
into a session line.

Usage:
    python tools/activity_log.py [--limit N] [--since DURATION] [--env sit|prod] [--no-sync]

Examples:
    python tools/activity_log.py                    # last 200 events, last 24h
    python tools/activity_log.py --limit 500 --since 7d
    python tools/activity_log.py --env sit
    python tools/activity_log.py --health --env prod [--view version|week|hour]   # aggregate health report
    python tools/activity_log.py --version-users 2.6.5 --env prod               # who is on an app version

Notes:
    - Reads the local Axiom store (tools/axiom_store.py, F3Go30-43qv), first syncing the selected
      env(s) from Axiom — both when --env is omitted; --no-sync skips the network and reads what
      is already stored. Without duckdb installed it warns and reads live Axiom instead (last 30 days).
    - A leading section prints ahead of the main log: server-side exceptions ([SERVER ERROR],
      any GasLogger 'error'/'*.error' tag), client-captured crashes/errors ([CLIENT ERROR],
      captureClientError_ in static-pages/src/index.html, F3Go30-xyri), and reconnect-poll runs
      that never recovered on their own ([RECONNECT GAVE UP], F3Go30-n40u — 30 failed attempts,
      ~5min, banner left up with only the manual reload button). A [RECONNECTED] line (poll
      succeeded — the client healed itself) appears inline in the main log but is NOT flagged in
      that section, since it needed no investigation. Routine intermediate failed-poll ticks are
      dropped entirely — one every 10s mid-outage is expected noise, not a per-tick signal.
    - Nag opt-in status per PAX is NOT logged anywhere (PII masking) — it only lives in
      the Responses sheet's "NAG Email" column. This script instead reports actual nag
      email SEND activity (sendNagEmail.complete / .sendFailed), which is aggregated
      per-team-per-run, not per individual PAX.
    - --env maps to the `target` field stamped by GasLogger on every event: TEMPLATE (prod)
      or TEST (sit) — see tools/manage-deployments.js.
    - Check-in entry path (which front end / which credential) is NOT on the
      checkinWebapp.identify event itself — it is reconstructed by joining that event to the
      doGet/doPost request event from the same execution via `execId`. See _entry_path_ below.
    - Registering is two separate executions: the signup form's PaxDB prefill LOOKUP
      (signupWebapp.identify, handleSignupIdentify_) and the WRITE that follows it
      (signupWebapp.save, handleSignupSave_). Only the write says whether the PAX was new;
      a lookup happens whether or not anything is ever saved. They are reported as
      [SIGNUP LOOKUP] and [SIGNUP NEW] / [SIGNUP UPDATE] accordingly — see
      _signup_exec_index_ and _attribute_signup_saves_ below.
    - [CACHE] lines are TrackerEditTrigger.js's onEdit handler (handleTrackerEdit_) firing on a
      manual Tracker/Responses/Bonus Tracker sheet edit — ADR-016's onEdit half of PaxCache
      freshness. `patched` means a narrow single-PAX-row patch (tryPatchSinglePaxRow_te_);
      `invalidated` means a whole-sheet PaxCache + CacheService wipe (the more expensive path,
      wipePaxCacheAndRelatedCachesForSheet_). Both events carry an f3Name whenever the edit was
      narrowed down to a single row (best-effort — an edit that can't be narrowed to a row at all,
      e.g. Bonus Tracker or a multi-cell paste, logs with no name) and a `range` field (the
      touched A1 notation, e.g. "A1:C5" for a paste vs "D2" for one cell) — range is the only clue
      left when f3Name is missing, since it distinguishes a Bonus Tracker edit / header-row edit /
      bulk paste from each other at a glance. These lines are always standalone, never joined into
      a PAX's [SESSION] — the edit is a sheet-owner action, not part of that PAX's own check-in
      flow.
    - [PAX VIEW] lines are the pax-detail popup (handlePaxGoals_, script/dashboardWebapp.js) — a
      PAX tapping a tile/board row, or paging prev/next, to view a teammate's WHO/WHAT/HOW.
      Grouped into the *viewer's* session, not the target's — `f3Name` on this event is who is
      doing the looking, not who's being looked at, since it's the viewer's activity that this
      collapses alongside VIEW CHECKIN/CHECKIN/DASHBOARD/BONUS. The viewer's identity comes only
      from the resolvedContext handle echoed on the request (never re-resolved server-side), so a
      stale/missing handle reports as an unknown viewer ('?') rather than being dropped.
    - [SCORECARD] lines are Scorecard (HIM Ladder / Top Teams) navigation — opening it, switching
      the Ladder/Teams tab, switching the ranked metric, paging its month nav
      (static-pages/src/index.html's openScorecard_ and friends). Scorecard renders entirely
      client-side from the already-fetched dashboard payload, so none of this issues its own
      server call; each is instead captured via the F3Go30-xyri clientTelemetry pipeline (kind
      'scorecardView') and uploaded opportunistically on the next real request, so a line can
      trail its actual click by a while if the PAX doesn't do anything else right away. Grouped
      into the PAX's session like PAX VIEW/DASHBOARD/BONUS.
    - [REDIRECT] lines are legacy ?cmd=checkin/?cmd=signup/home arrivals landing on the GAS
      "has moved" interstitial (logStaticRedirect_, script/WebApp.js) before the PAX taps through
      to the static front end. Never attributable to a PAX from Axiom alone (no f3Name is logged
      here, by the PII rule, and the token isn't re-logged on any later event to join against) —
      only the saved-link token itself is shown when present. The resolved PAX name, when the
      token matches a live session, is written to the spreadsheet's own Activity tab instead
      (see tools/callWebapp.js getSheet --body '{"sheetName":"Activity"}').
"""
import argparse
import pathlib
import sys
from datetime import datetime, timedelta, timezone

sys.path.insert(0, str(pathlib.Path(__file__).parent))
import axiom_store
from query_axiom import (ENV_TARGET, query, require_axiom_credentials, _filters, _parse_duration,
                         _parse_instant, _window)

# Activities within this many seconds of each other, for the same PAX, are treated as one
# authentication session and collapsed onto a single report line.
SESSION_GAP_SECONDS = 300

_SESSION = 'session'
_STANDALONE = 'standalone'

# signupWebapp.save `mode` (handleSignupSave_, script/signupWebapp.js) -> report label. This is
# the only event that distinguishes a first-time registration from a returning PAX re-saving one.
_SIGNUP_SAVE_LABELS = {'insert': 'SIGNUP NEW', 'update': 'SIGNUP UPDATE'}


def _entry_front_end_(data: dict) -> str | None:
    """Which front end issued this doGet/doPost request, or None if it isn't a check-in request.

    Four paths reach handleCheckinIdentify_ (script/dashboardWebapp.js), and the identify event
    alone can only tell token-vs-typed (`viaToken`). The front end is only visible on the request
    event that opened the same execution:

      doGet  cmd=checkin (+id=<guid>)     -> GAS-hosted CheckinApp.html, saved-link doGet
                                            (renderCheckinPage_, script/dashboardWebapp.js)
      doPost cmd=checkin, formIdentify=1  -> GAS-hosted page's typed-identify <form target="_top">
                                            (renderCheckinPageForTypedIdentify_)
      doPost cmd=checkin, no formIdentify -> static check-in page's JSON callApi('identify')
                                            (handleCheckinPost_; static-pages/src/index.html)

    A doGet with no `id` renders the GAS page's blank identify form and never calls identify at
    all, so it has no identify event to join to — it is deliberately not reported as an entry.
    """
    parameter = data.get('parameter') or {}
    if parameter.get('cmd') != 'checkin':
        return None
    if data.get('name') == 'doGet':
        return 'GAS page' if parameter.get('id') else None
    if data.get('name') == 'doPost':
        return 'GAS page' if parameter.get('formIdentify') == '1' else 'static page'
    return None


def _build_entry_index_(matches: list) -> dict:
    """Maps execId -> front-end label, from the doGet/doPost request events in the same result
    set. A check-in execution logs its request event before its identify event, so the pair is
    normally both present; near the query's oldest edge the request event can fall outside the
    window, in which case the identify event just reports an unknown front end.
    """
    index = {}
    for event in matches:
        data = event.get('data', {})
        exec_id = data.get('execId')
        if not exec_id:
            continue
        front_end = _entry_front_end_(data)
        if front_end:
            index[exec_id] = front_end
    return index


def _signup_exec_index_(matches: list) -> dict:
    """Maps execId -> the signup facts scattered across other events in the same execution.

    handleSignupSave_ (script/signupWebapp.js) logs the insert/update decision on its own event,
    but the two things that make that decision readable are logged separately within the same
    execution:

      findMostRecentPaxRecordForName_.done  `found`   -> has this PAX any PRIOR month's PaxDB
                                                        record (target month excluded)? This is
                                                        the "currently participating" answer
                                                        written to the Responses sheet.
      upsertPaxDbRow_                       `created` -> was the PaxDB row new, or patched?

    `f3Name` is picked up from any event in the execution that carries it; on the save execution
    that is only true once the GAS side stamps it (see _attribute_signup_saves_ for the fallback
    used on executions logged before that).
    """
    index = {}
    for event in matches:
        data = event.get('data', {})
        exec_id = data.get('execId')
        if not exec_id:
            continue
        name = data.get('name')
        entry = index.setdefault(exec_id, {})
        if data.get('f3Name'):
            entry['f3Name'] = data['f3Name']
        if name == 'findMostRecentPaxRecordForName_.done':
            entry['priorMonth'] = data.get('found')
        elif name == 'upsertPaxDbRow_':
            entry['paxDbCreated'] = data.get('created')
    return index


def _legacy_token_exec_ids_(matches: list) -> set:
    """execIds whose identify resolved via a pre-rollout signed IdentityToken.js token rather
    than a CheckinSessions guid (checkinWebapp.identify.legacyTokenUsed, resolveCheckinToken_dw_).
    Called out per-entry so the taper-off this event exists to monitor is visible in the report.
    """
    return {
        event.get('data', {}).get('execId')
        for event in matches
        if event.get('data', {}).get('name') == 'checkinWebapp.identify.legacyTokenUsed'
        and event.get('data', {}).get('execId')
    }


def _fmt_time(iso_str: str) -> str:
    try:
        dt_utc = datetime.fromisoformat(iso_str.replace('Z', '+00:00'))
        dt_local = dt_utc.astimezone()
        return dt_local.strftime('%Y-%m-%d %H:%M:%S')
    except (ValueError, AttributeError):
        return iso_str


def _parse_epoch(iso_str: str):
    try:
        return datetime.fromisoformat(iso_str.replace('Z', '+00:00')).timestamp()
    except (ValueError, AttributeError):
        return None


def _classify(event: dict, entry_index: dict = None, legacy_exec_ids: set = None,
              signup_index: dict = None) -> dict | None:
    """Normalize one raw Axiom event into a trackable activity, or None if not a tracked type.

    `group` marks whether this activity can be merged into a same-PAX session line (_SESSION)
    or must always stand alone (_STANDALONE). `f3Name` is the session grouping key for _SESSION
    activities; for _STANDALONE ones it is informational (the signup lines use it to attribute
    a save to a PAX — see _attribute_signup_saves_).

    `entry_index` / `legacy_exec_ids` come from _build_entry_index_ / _legacy_token_exec_ids_ and
    only affect the VIEW CHECKIN line's entry-path detail. `signup_index` comes from
    _signup_exec_index_ and only affects the signup lines.

    A returned activity carries either a finished `detail`, or a `detail_fmt` with a `{who}`
    placeholder that _attribute_signup_saves_ fills in a later chronological pass.
    """
    entry_index = entry_index or {}
    legacy_exec_ids = legacy_exec_ids or set()
    signup_index = signup_index or {}
    data = event.get('data', {})
    name = data.get('name', '')
    ts_iso = event.get('_time', '')
    ts_str = _fmt_time(ts_iso)
    epoch = _parse_epoch(ts_iso)

    # The signup form's PaxDB prefill lookup (handleSignupIdentify_) — reported for both outcomes,
    # and deliberately NOT called a signup: it is a read, and nothing may ever be saved after it.
    if name == 'signupWebapp.identify' and data.get('matched') is not None:
        facts = signup_index.get(data.get('execId'), {})
        f3_name = data.get('f3Name') or facts.get('f3Name') or '?'
        if data.get('matched') is True:
            team = data.get('team', '?')
            team_type = data.get('teamType', '')
            outcome = f"existing record found, prefilled → team {team} ({team_type})"
        else:
            outcome = "no existing record — form starts blank"
        return {'ts': epoch, 'ts_str': ts_str, 'group': _STANDALONE, 'f3Name': f3_name,
                'label': 'SIGNUP LOOKUP', 'detail': f"{f3_name}: signup form lookup, {outcome}"}

    # The write that follows the lookup (handleSignupSave_). `mode` is absent on this event's
    # other uses (trackerRowAdded), which are not registration outcomes and are skipped.
    if name == 'signupWebapp.save' and data.get('mode') in _SIGNUP_SAVE_LABELS:
        facts = signup_index.get(data.get('execId'), {})
        mode = data['mode']
        what = ("new registration for this month" if mode == 'insert'
                else "existing registration for this month re-saved")
        prior = facts.get('priorMonth')
        history = ("first Go30 month" if prior is False else
                   "returning from a prior month" if prior is True else
                   "prior participation unknown")
        return {'ts': epoch, 'ts_str': ts_str, 'group': _STANDALONE,
                'f3Name': data.get('f3Name') or facts.get('f3Name'),
                'label': _SIGNUP_SAVE_LABELS[mode], 'detail': None,
                'detail_fmt': "{who}: " + f"{what} ({history})"}

    if name == 'signupWebapp.save.emailChanged':
        facts = signup_index.get(data.get('execId'), {})
        return {'ts': epoch, 'ts_str': ts_str, 'group': _STANDALONE,
                'f3Name': data.get('f3Name') or facts.get('f3Name'),
                'label': 'SIGNUP EMAIL', 'detail': None,
                'detail_fmt': "{who}: signed up under a new email; prior row retired (DELETED)"}

    if name == 'checkinWebapp.identify':
        f3_name = data.get('f3Name', '?')
        front_end = entry_index.get(data.get('execId'), 'unknown front end')
        credential = "saved link" if data.get('viaToken') else "typed name+email"
        if data.get('execId') in legacy_exec_ids:
            credential += ", legacy token"
        return {'ts': epoch, 'ts_str': ts_str, 'group': _SESSION, 'f3Name': f3_name,
                'label': 'VIEW CHECKIN', 'detail': f"check-in page ({front_end}, {credential})"}

    if name == 'checkinWebapp.checkin':
        f3_name = data.get('f3Name', '?')
        day = data.get('day', '?')
        value = data.get('value')
        result = "YES" if value == 1 else "NO" if value == 0 else "?"
        return {'ts': epoch, 'ts_str': ts_str, 'group': _SESSION, 'f3Name': f3_name,
                'label': 'CHECKIN', 'detail': f"checked in ({day}): {result}"}

    if name == 'checkinWebapp.dashboard':
        f3_name = data.get('f3Name', '?')
        return {'ts': epoch, 'ts_str': ts_str, 'group': _SESSION, 'f3Name': f3_name,
                'label': 'DASHBOARD', 'detail': "dashboard"}

    if name == 'checkinWebapp.bonusAdd':
        f3_name = data.get('f3Name', '?')
        bonus_type = data.get('type', '?')
        return {'ts': epoch, 'ts_str': ts_str, 'group': _SESSION, 'f3Name': f3_name,
                'label': 'BONUS', 'detail': f"added bonus {bonus_type}"}

    # The pax-detail popup (F3Go30 pax-detail popup + prev/next teammate nav, handlePaxGoals_,
    # script/dashboardWebapp.js) — a PAX tapping a tile/board row (or paging prev/next) to view a
    # teammate's WHO/WHAT/HOW. Grouped into the *viewer's* session (not the target's) — it's the
    # viewer looking around, not an activity of the pax being looked at. `viewerF3Name` is only as
    # good as the echoed resolvedContext handle on the request; a stale/missing handle logs an
    # unknown viewer rather than failing the lookup (see handlePaxGoals_).
    if name == 'checkinWebapp.paxDetail':
        target = data.get('f3Name', '?')
        viewer = data.get('viewerF3Name') or '?'
        return {'ts': epoch, 'ts_str': ts_str, 'group': _SESSION, 'f3Name': viewer,
                'label': 'PAX VIEW', 'detail': f"viewed {target}'s pax-detail"}

    if name == 'handleTrackerEdit_.patched':
        sheet_name = data.get('sheetName', '?')
        sheet_id = data.get('sheetId', '?')
        f3_name = data.get('f3Name')
        cell_range = data.get('range')
        who = f" pax={f3_name}" if f3_name else ""
        where = f" range={cell_range}" if cell_range else ""
        return {'ts': epoch, 'ts_str': ts_str, 'group': _STANDALONE, 'f3Name': None,
                'label': 'CACHE PATCH', 'detail': f"onEdit refresh: {sheet_name} row patched (sheetId={sheet_id}){who}{where}"}

    if name == 'handleTrackerEdit_.invalidated':
        sheet_name = data.get('sheetName', '?')
        sheet_id = data.get('sheetId', '?')
        f3_name = data.get('f3Name')
        cell_range = data.get('range')
        who = f" pax={f3_name}" if f3_name else ""
        where = f" range={cell_range}" if cell_range else ""
        return {'ts': epoch, 'ts_str': ts_str, 'group': _STANDALONE, 'f3Name': None,
                'label': 'CACHE WIPE', 'detail': f"onEdit refresh: {sheet_name} whole-sheet cache wiped (sheetId={sheet_id}){who}{where}"}

    if name == 'sendNagEmail.complete':
        emails_sent = data.get('emailsSent', '?')
        teams_notified = data.get('teamsNotified') or []
        teams = ", ".join(t.get('team', '?') for t in teams_notified) if teams_notified else "-"
        return {'ts': epoch, 'ts_str': ts_str, 'group': _STANDALONE, 'f3Name': None,
                'label': 'NAG EMAIL', 'detail': f"sent={emails_sent} teams=[{teams}]"}

    if name == 'sendNagEmail.sendFailed':
        team = data.get('team', '?')
        error = data.get('error', '?')
        return {'ts': epoch, 'ts_str': ts_str, 'group': _STANDALONE, 'f3Name': None,
                'label': 'NAG FAILED', 'detail': f"team={team} error={error}"}

    # A client-captured record (F3Go30-xyri error capture / F3Go30-n40u reconnect-poll, both
    # funneled through captureClientTelemetry_ in static-pages/src/index.html and uploaded via
    # handleClientTelemetryPost_/ClientTelemetryLog.js as one event per record, tag
    # 'clientTelemetry', `kind` distinguishing the two). These are the only events in this report
    # that reflect what actually happened on a PAX's own device — a crash/thrown error, or a
    # transport outage the client was silently retrying through.
    if name == 'clientTelemetry' and data.get('kind') == 'error':
        f3_name = data.get('f3Name') or '?'
        action = data.get('action') or '?'
        err_text = data.get('errorText', '?')
        flags = []
        if data.get('isTransport'):
            flags.append('transport')
        if data.get('abortedAtTimeout'):
            flags.append('timeout')
        flag_str = f" [{', '.join(flags)}]" if flags else ""
        return {'ts': epoch, 'ts_str': ts_str, 'group': _STANDALONE, 'f3Name': f3_name,
                'label': 'CLIENT ERROR',
                'detail': f"{f3_name}: {action} → {err_text}{flag_str} (client v{data.get('clientVersion', '?')})"}

    if name == 'clientTelemetry' and data.get('kind') == 'reconnectPoll':
        f3_name = data.get('f3Name') or '?'
        attempt = data.get('attempt')
        elapsed = data.get('elapsedMs')
        elapsed_s = f"{elapsed / 1000:.0f}s" if isinstance(elapsed, (int, float)) else '?'
        outcome = data.get('outcome')
        if outcome == 'recovered':
            return {'ts': epoch, 'ts_str': ts_str, 'group': _STANDALONE, 'f3Name': f3_name,
                    'label': 'RECONNECTED',
                    'detail': f"{f3_name}: connection recovered after {attempt} attempt(s), ~{elapsed_s} outage"}
        # Every 10s failed poll tick is expected noise mid-outage and not individually
        # actionable; only the give-up point (RECONNECT_POLL_MAX_ATTEMPTS_ in index.html, 30
        # attempts / ~5min) is worth a line — it means the PAX was left stuck on the error banner
        # with only the manual reload button, never auto-recovering.
        if outcome == 'failed' and isinstance(attempt, int) and attempt >= 30:
            return {'ts': epoch, 'ts_str': ts_str, 'group': _STANDALONE, 'f3Name': f3_name,
                    'label': 'RECONNECT GAVE UP',
                    'detail': f"{f3_name}: still unreachable after {attempt} attempts (~{elapsed_s}) — gave up auto-retrying, reload button offered"}
        return None

    # Scorecard (HIM Ladder / Top Teams) renders entirely client-side from the dashboard payload
    # already cached in state.board (static-pages/src/index.html's openScorecard_/
    # loadScorecardMonthData_) — opening it, switching the Ladder/Teams tab, switching the ranked
    # metric, and paging its month nav none of them issue a dedicated server call, so this
    # clientTelemetry kind ('scorecardView', captured at each of those call sites) is the only way
    # any of it reaches this log. `ts` is stamped at the moment of the click, not the (possibly
    # much later, opportunistic) upload, so ordering against the rest of the PAX's session is
    # accurate. Grouped into the PAX's _SESSION like PAX VIEW/DASHBOARD/BONUS above — it's part of
    # the same sitting, not a standalone event.
    if name == 'clientTelemetry' and data.get('kind') == 'scorecardView':
        f3_name = data.get('f3Name') or '?'
        sub_action = data.get('action') or '?'
        month_key = data.get('monthKey') or '?'
        if sub_action == 'open':
            detail = f"opened Scorecard ({data.get('view', '?')} view, month={month_key})"
        elif sub_action == 'tab':
            detail = f"Scorecard tab → {data.get('view', '?')} (month={month_key})"
        elif sub_action == 'metric':
            detail = f"Scorecard metric → {data.get('metric', '?')} (month={month_key})"
        elif sub_action == 'month':
            direction = 'forward' if (data.get('delta') or 0) > 0 else 'back'
            detail = f"Scorecard month nav {direction} → {month_key}"
        else:
            detail = f"Scorecard {sub_action} (month={month_key})"
        return {'ts': epoch, 'ts_str': ts_str, 'group': _SESSION, 'f3Name': f3_name,
                'label': 'SCORECARD', 'detail': detail}

    # A button press captured on the PAX's device (F3Go30-2hr6, kind 'tap'): action is the button
    # id (calendar-selection ids carry @<date>), or 'checkinWrite' for the intent recorded just
    # before a check-in POST, which carries the same clientRequestId as that request's doPost row.
    # `ts` is the moment of the press, not the (possibly much later) upload, so these interleave
    # accurately with the server events of the same sitting — and a press with no server event
    # after it is exactly the dropped-write signature this record exists to expose.
    if name == 'clientTelemetry' and data.get('kind') == 'tap':
        f3_name = data.get('f3Name') or '?'
        action = data.get('action') or '?'
        if action == 'checkinWrite':
            detail = (f"check-in write intent: day={data.get('day', '?')} value={data.get('value', '?')} "
                      f"req={str(data.get('clientRequestId') or '?')[:8]}")
        else:
            detail = f"tapped {action}"
        return {'ts': epoch, 'ts_str': ts_str, 'group': _SESSION, 'f3Name': f3_name,
                'label': 'TAP', 'detail': detail}

    # F3Go30-0vzq: identify round-trip timing and the calendar's "Loading..." (month lists unknown)
    # marker. Tag-specific data is under ctx (no new Axiom top-level fields).
    if name == 'clientTelemetry' and data.get('kind') in ('identifyTiming', 'calAwaitingLists'):
        f3_name = data.get('f3Name') or '?'
        ctx = data.get('ctx') or {}
        if data.get('kind') == 'identifyTiming':
            issued, received = ctx.get('issuedTs'), ctx.get('receivedTs')
            took = f"{received - issued}ms" if isinstance(issued, (int, float)) and isinstance(received, (int, float)) else 'no response'
            detail = (f"identify {took} matched={ctx.get('matched')} "
                      f"paintedFromSnapshot={ctx.get('paintedFromSnapshot')}")
            label = 'IDENTIFY'
        elif 'waitedMs' in ctx:
            detail = f"calendar lists arrived after {ctx['waitedMs']}ms awaiting"
            label = 'CAL WAIT'
        else:
            detail = f"calendar awaiting month lists ({ctx.get('sinceLaunchMs', '?')}ms after launch)"
            label = 'CAL WAIT'
        return {'ts': epoch, 'ts_str': ts_str, 'group': _SESSION, 'f3Name': f3_name,
                'label': label, 'detail': detail}

    # Any server-side caught exception: either GasLogger.run()'s own catch-all (tag 'error', every
    # trigger/entry point) or a hand-rolled dispatcher catch logged via GasLogger.logError (tag
    # '<site>.error', e.g. handleCheckinPost_.error/handleSignupPost_.error/
    # handleAdminPost_.error — see its docstring in GasLogger.js). logError stamps `message`;
    # a few older call sites that log directly via GasLogger.log(...) instead use `error`.
    if name == 'error' or name.endswith('.error'):
        message = data.get('message') or data.get('error') or '?'
        return {'ts': epoch, 'ts_str': ts_str, 'group': _STANDALONE, 'f3Name': None,
                'label': 'SERVER ERROR', 'detail': f"{name}: {message}"}

    # A legacy GAS URL (?cmd=checkin, ?cmd=signup, or bare home) arriving at the one-tap
    # "has moved" interstitial (logStaticRedirect_, script/WebApp.js). This is its own execution,
    # separate from any later identify — Axiom never carries f3Name here (PII rule), and the
    # token itself isn't re-logged on the later identify event either, so there is no reliable
    # join back to a PAX from Axiom data alone. Report the route and, when a saved-link token
    # rode along, the token itself — the closest thing to "who" that Axiom actually has. The
    # resolved PAX name (when the token matches a live CheckinSessions row) is only ever written
    # to the spreadsheet's own Activity tab (logActivity, GAS-side), not Axiom.
    if name.endswith('.staticRedirect') and name.startswith('render'):
        route = {'renderHomePage_.staticRedirect': 'home', 'renderSignupPage_.staticRedirect': 'signup',
                 'renderCheckinPage_.staticRedirect': 'check-in'}.get(name, name)
        token = data.get('token')
        who = f"token={token}" if token else "no token (anonymous arrival)"
        return {'ts': epoch, 'ts_str': ts_str, 'group': _STANDALONE, 'f3Name': None,
                'label': 'REDIRECT', 'detail': f"legacy {route} link → static interstitial ({who})"}

    return None


def _attribute_signup_saves_(activities: list) -> list:
    """Fill the `{who}` placeholder on signup-write lines. `activities` must be chronological.

    The save runs in its own execution (a fresh doPost), so it cannot be joined to the lookup by
    execId the way the check-in entry path is. Where the GAS side stamps f3Name on the save event
    the name is exact; on executions logged before that it is inferred from the most recent
    signup-form lookup within SESSION_GAP_SECONDS and prefixed '~' to mark it as inferred. Two
    PAX signing up concurrently can defeat that inference, which is why the '~' is there.
    """
    last_lookup = None  # (epoch, f3Name)
    for act in activities:
        if act['label'] == 'SIGNUP LOOKUP' and act.get('f3Name') and act.get('ts'):
            last_lookup = (act['ts'], act['f3Name'])
        fmt = act.pop('detail_fmt', None)
        if not fmt:
            continue
        who = act.get('f3Name')
        if not who and last_lookup and act.get('ts') and act['ts'] - last_lookup[0] <= SESSION_GAP_SECONDS:
            who = '~' + last_lookup[1]
        act['detail'] = fmt.format(who=who or '?')
    return activities


def _format_tag(label: str) -> str:
    return f"[{label}]".ljust(16)


def _group_sessions(activities: list) -> list:
    """Collapse consecutive same-PAX _SESSION activities within SESSION_GAP_SECONDS into one
    [SESSION] line each; _STANDALONE activities always get their own line. `activities` must
    already be in chronological order.
    """
    lines = []
    pending = None  # {'key', 'f3Name', 'ts_str', 'last_ts', 'labels': [...], 'details': [...]}

    def flush():
        nonlocal pending
        if pending is None:
            return
        if len(pending['details']) == 1:
            lines.append(f"{pending['ts_str']}  {_format_tag(pending['labels'][0])} {pending['f3Name']}: {pending['details'][0]}")
        else:
            chain = " → ".join(pending['details'])
            lines.append(f"{pending['ts_str']}  {_format_tag('SESSION')} {pending['f3Name']}: {chain}")
        pending = None

    for act in activities:
        if act['group'] != _SESSION:
            flush()
            lines.append(f"{act['ts_str']}  {_format_tag(act['label'])} {act['detail']}")
            continue

        key = (act['f3Name'] or '').strip().lower()
        same_session = (
            pending is not None and pending['key'] == key and act['ts'] is not None
            and pending['last_ts'] is not None and act['ts'] - pending['last_ts'] <= SESSION_GAP_SECONDS
        )
        if same_session:
            pending['labels'].append(act['label'])
            pending['details'].append(act['detail'])
            pending['last_ts'] = act['ts']
        else:
            flush()
            pending = {'key': key, 'f3Name': act['f3Name'], 'ts_str': act['ts_str'],
                       'last_ts': act['ts'], 'labels': [act['label']], 'details': [act['detail']]}

    flush()
    return lines


def _stored_matches(args, envs) -> list:
    """Newest-first legacy-shape events for the last --since from the local store (<= limit*3)."""
    end = datetime.now(timezone.utc)
    stored = [r for env in envs for r in axiom_store.event_rows(
        env, start=end - _parse_duration(args.since), end=end + timedelta(minutes=1))]
    stored.sort(key=lambda r: r["_time"], reverse=True)
    return axiom_store.to_legacy_matches(stored[:args.limit * 3])


def _live_matches(args) -> list:
    """Same rows straight from Axiom — the fallback when duckdb is not installed."""
    dataset, token = require_axiom_credentials()
    result = query(dataset, token, limit=args.limit * 3, since=_parse_duration(args.since),
                   side=None, name=None, where=" and ".join(_filters(env=args.env)) or None)
    return result.get("matches", [])


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--limit", "-n", type=int, default=200, help="Max summaries to output (default: 200)")
    parser.add_argument("--since", help="How far back to look, e.g. 30m, 2h, 1d (default: 24h; --health defaults to --weeks)")
    parser.add_argument("--env", choices=sorted(ENV_TARGET), help="Filter to SIT (TEST) or PROD (TEMPLATE) deploy target")
    health = parser.add_argument_group("--health mode (aggregate comparison by version and week, F3Go30-lsoj)")
    health.add_argument("--health", action="store_true",
                        help="Print the aggregate health report instead of the session narrative (requires --env)")
    health.add_argument("--weeks", type=int, default=4,
                        help="Default window: this many whole weeks (Sunday start, UTC) plus the current "
                             "partial week, when neither --since nor --start is given (default: 4)")
    health.add_argument("--start", help="Absolute window start, ISO-8601 (overrides --since)")
    parser.add_argument("--no-sync", action="store_true",
                        help="Skip the Axiom sync and read the local store as it is (no network)")
    health.add_argument("--end", help="Absolute window end, ISO-8601 (default: now)")
    health.add_argument("--format", choices=["text", "md", "json"], default="text",
                        help="Report format: text (default, for reading), md (markdown), json (for analysis)")
    health.add_argument("--out", help="Also write the report to this file")
    health.add_argument("--view", choices=["all", "version", "week", "hour"], default="all",
                        help="--health: print only the by-version, by-week or by-hour tables, without "
                             "the findings (default: all)")
    parser.add_argument("--version-users", metavar="X.Y.Z",
                        help="Who is on this app (client) version and how recently, with the newest "
                             "version each PAX has moved to (requires --env; uses the --health window "
                             "and --format/--out options; local store only)")
    args = parser.parse_args()

    if (args.health or args.version_users) and not args.env:
        parser.error("--health / --version-users require --env sit|prod")
    envs = [args.env] if args.env else sorted(ENV_TARGET)
    live = not axiom_store.AVAILABLE
    if live:
        print("WARNING: duckdb not installed — reading live Axiom, last 30 days only; install: "
              f"{axiom_store.INSTALL_CMD}", file=sys.stderr)
    elif not args.no_sync:
        for env in envs:
            print(f"synced {env}: {axiom_store.sync(env)}", file=sys.stderr)

    if args.version_users:
        if live:
            print(f"--version-users needs the local store (duckdb); install: {axiom_store.INSTALL_CMD}",
                  file=sys.stderr)
            return 2
        return _version_users_main(args)
    if args.health:
        return _health_main(args, live)
    args.since = args.since or "24h"

    matches = _live_matches(args) if live else _stored_matches(args, envs)

    # Built over the whole raw result set (not just the classified activities) — the doGet/doPost
    # request events these join against are never themselves reported as activities.
    entry_index = _build_entry_index_(matches)
    legacy_exec_ids = _legacy_token_exec_ids_(matches)
    signup_index = _signup_exec_index_(matches)

    activities = [c for c in (_classify(e, entry_index, legacy_exec_ids, signup_index) for e in matches) if c]
    activities.reverse()  # chronological, oldest first
    activities = _attribute_signup_saves_(activities)

    # Surfaced separately, up front, ahead of the --limit truncation below — these are the
    # labels worth a human's attention: server-side exceptions, client-captured crashes/errors,
    # and reconnect-poll runs that never recovered on their own (see _classify for what each
    # covers). A [RECONNECTED] line is deliberately NOT flagged here — it means the client's own
    # retry logic already fixed things; only include it if it's useful context alongside a nearby
    # flagged line.
    _ALERT_LABELS = {'SERVER ERROR', 'CLIENT ERROR', 'RECONNECT GAVE UP'}
    alerts = [a for a in activities if a['label'] in _ALERT_LABELS]
    if alerts:
        print(f"\n{len(alerts)} error(s)/reconnect failure(s) to investigate, {args.since} lookback")
        print("-" * 90)
        for a in alerts:
            print(f"{a['ts_str']}  {_format_tag(a['label'])} {a['detail']}")
        print("-" * 90)
    else:
        print(f"\nNo errors or reconnect failures in the {args.since} lookback.")

    summaries = _group_sessions(activities)
    summaries = summaries[:args.limit]

    print(f"\n{len(summaries)} activities, {args.since} lookback")
    print("=" * 90)
    for s in summaries:
        print(s)
    print("=" * 90)

    return 0


def _health_window(args):
    """(start, end) for --health / --version-users: --start/--since, else --weeks whole weeks."""
    end = _parse_instant(args.end) if args.end else None
    if args.start or args.since:
        start, end = _window(_parse_duration(args.since) if args.since else None,
                             _parse_instant(args.start) if args.start else None, end)
    else:
        # Whole weeks, so only the current week is partial and every earlier week compares.
        end = end or datetime.now(timezone.utc)
        sunday = (end - timedelta(days=(end.weekday() + 1) % 7)).replace(
            hour=0, minute=0, second=0, microsecond=0)
        start = sunday - timedelta(weeks=args.weeks)
    return start, end


def _emit(text, args):
    print(text)
    if args.out:
        out = pathlib.Path(args.out)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(text)
        print(f"Wrote {out}", file=sys.stderr)


def _version_users_main(args) -> int:
    import activity_health
    start, end = _health_window(args)
    fmt = "%Y-%m-%dT%H:%M:%SZ"
    rows = activity_health.fetch_version_usage(axiom_store.connect([args.env]), args.env, start, end)
    users = activity_health.version_users(rows, args.version_users, end.strftime(fmt))
    _emit(activity_health.render_version_users(users, args.version_users, args.env, start.strftime(fmt),
                                               end.strftime(fmt), args.format), args)
    return 0


def _health_main(args, live=False) -> int:
    import activity_health
    start, end = _health_window(args)
    fmt = "%Y-%m-%dT%H:%M:%SZ"
    if live:
        raw = activity_health.fetch_live(*require_axiom_credentials(), args.env, start, end)
    else:
        raw = activity_health.fetch(axiom_store.connect([args.env]), args.env, start, end)
    report = activity_health.build_report(raw, args.env, start.strftime(fmt), end.strftime(fmt),
                                          datetime.now(timezone.utc).strftime(fmt))
    report = activity_health.select_view(report, args.view)
    render = {"text": activity_health.render_text, "md": activity_health.render_markdown,
              "json": activity_health.render_json}[args.format]
    _emit(render(report), args)
    return 0


if __name__ == "__main__":
    sys.exit(main())
