# Accessibility

Target: WCAG 2.2, level AA. Last checked: 2027-01-02.

The audit below was made by an AI auditor with scripts in a real browser. It found 16 violations. All 16 are fixed, together with its recommendations and low items. **No person has tested the app with a screen reader yet**, so do not call it conformant. See "Not tested" at the end.

Checked again after the fixes:

- `npm run test:keyboard` checks the focus in the menu, lists, chat, dialogs and workflow editor, and that 28 pages fit 320 pixels. All checks pass.
- axe (WCAG 2.2 A and AA, and best practice) finds nothing on any page, at 1280 and 375 pixels.

Where the fix differs from the proposal:

| Finding | Solution |
| --- | --- |
| 3, 13 Focus is lost | One place handles this for all pages: `useKeepFocus` moves the focus to the closest part of the page around the button that disappeared |
| 5 One arrow key acts | Arrow keys open the list, and Enter chooses. No extra button is needed |
| 14 Required fields | Marked on the task form. Other forms have `required` fields without a visible mark |

---

## Audit report before the fixes: OrchestAI web app (WCAG 2.2 AA, DEEP)

**Result: not AA yet.** There is no critical blocker and no keyboard trap. I found 16 violations: 7 High, 9 Medium. There are also 3 Medium recommendations and 6 Low items. Most High items share a few causes, so one change can fix several.

**How it was tested**
- Scripts with Playwright and Chromium on http://127.0.0.1:3000. I also read the source and the axe JSON, which is clean on all 60 + 4 entries.
- No AI call was made and no real approval was decided. Run, chat and approval changes were simulated by faking API answers in the browser.
- I created one workflow and deleted it again (HTTP 204). A check after the main tests found no leftovers.
- I changed no repository file. `git status` shows `docs/SECURITY.md` as modified; that is not from me.
- Scripts and pictures are in `a temporary folder`. To repeat a test, run `node <script>` there. `wf.cjs` creates its own workflow. `misc.cjs`, `p2.cjs` and `p3.cjs` need one from `wf.cjs`, and `p3.cjs` deletes it.
- `references/accessibility-checklist.md` does not exist in the repository, so I used the WCAG 2.2 criteria directly.

All paths below are relative to `apps/web/src/`.

### Scorecard

| Area | Status | Notes |
|---|---|---|
| Keyboard | **Fail** | Hidden menu takes focus; focus gets lost; canvas steps show no focus |
| Focus visible | Partial | Good almost everywhere; fails on canvas steps and ghost buttons |
| Dialogs | Pass | Focus stays inside, Escape works, focus returns to the opener |
| Screen reader support (by code and DOM) | Partial | Good names and landmarks; run status and counts are not announced |
| Contrast | Partial | Text passes; field borders, selected states and workflow lines fail 3:1 |
| Forms and errors | Partial | Errors linked to fields; required fields not marked; some errors hidden behind dialogs |
| Structure, titles, language | Partial | `lang`, one `h1`, page titles good; `/login`, `/invite` and the 404 page have no own title |
| 320 px reflow | Partial | Only `/runs` fails (47 px too wide) |
| 200% zoom | Partial | Content fits; the menu problem (finding 1) appears at 200% zoom on a 1280 px screen |
| Text spacing (1.4.12) | Pass | No overflow and no new clipped text in 27 routes |
| Target size 24x24 | Pass | Small links have enough space around them; the small canvas dots have a select as an alternative |
| Dragging (2.5.7) | Partial | Connecting has an alternative; moving a step does not |

### HIGH

#### 1. Small-screen menu: 26 invisible focus stops, and the keyboard cannot close it
- **SC:** 2.4.3, 2.4.7, 2.1.1, 4.1.2
- **Where:** `components/AppShell.tsx:175-180` (aside), `:167-173` (backdrop), `:258-267` (menu button)
- **Evidence** (`mobile.cjs`, 640x450, which is 1280 px at 200% zoom):
  - With the menu closed, the first visible focus stop is Tab number 27. The first 26 are off screen (x = -256 and similar).
  - After opening, focus stays on the menu button, and Tab goes to the page behind the backdrop.
  - Escape does nothing. There is no close button. A link to the current page does not close it either.
  - The button has no `aria-expanded`.
- **Who:** keyboard users who zoom, phone users with a keyboard, screen reader users.
- **Fix:**
```tsx
const menuButton = useRef<HTMLButtonElement>(null);
const aside = useRef<HTMLElement>(null);
const closeMenu = () => { setSidebarOpen(false); menuButton.current?.focus(); };
useEffect(() => { if (sidebarOpen) aside.current?.querySelector<HTMLElement>('a,button')?.focus(); }, [sidebarOpen]);

<aside id="main-menu" ref={aside} onKeyDown={(e) => e.key === 'Escape' && sidebarOpen && closeMenu()}
  className={cx('… transition-[transform,visibility]',
    sidebarOpen ? 'visible translate-x-0' : 'invisible -translate-x-full lg:visible')}>
  <button type="button" className="lg:hidden …" onClick={closeMenu} aria-label="Close navigation menu">…</button>
…
<div inert={sidebarOpen} className="flex min-w-0 flex-1 flex-col">
<button ref={menuButton} aria-expanded={sidebarOpen} aria-controls="main-menu" …>
```
  Also close the menu when the window becomes wider than `lg`, or the page would stay `inert`.

#### 2. Focus is lost whenever a button goes into its loading state
- **SC:** 2.4.3
- **Where:** `components/ui.tsx:77` (`disabled={disabled || loading}`). It affects every `<Button loading>`.
- **Evidence** (`status.cjs`, `p2.cjs`): pressing Send in chat moved focus to BODY during sending, and it stayed there afterwards. The same happened with "Approve and continue". The user then starts again at the top, 26 Tabs before the content.
- **Fix:** keep the button focusable while loading.
```tsx
export function Button({ loading = false, disabled, onClick, type = 'button', ...props }) {
  return <button type={type} {...props} disabled={disabled} aria-disabled={loading || undefined}
    onClick={(e) => { if (loading) { e.preventDefault(); return; } onClick?.(e); }}
```
  Add `aria-disabled:cursor-not-allowed aria-disabled:opacity-50` to the classes. Chat also passes `disabled={disabled || !text.trim()}` (`Chat.tsx:64`), so after sending, put focus back into the message field.

#### 3. Workflow editor: focus is lost after most panel actions
- **SC:** 2.4.3
- **Where:** `app/(app)/workflows/[id]/page.tsx:145-148` (remove), `:184-193` (Undo), `:253-306` (panel); `components/workflow/StepSettings.tsx:468` and `:416`
- **Evidence** (`wf.cjs`, `p3.cjs`): focus went to BODY after each of these:
  - opening a step from the list
  - "All steps"
  - "Delete step"
  - "Remove connection"
  - Escape on a canvas step
  - the last Undo
- **Impact:** every task is possible without a mouse: add, select, connect, move and delete all worked. But the user has to walk through the whole page again after each action.
- **Fix:** give focus to the panel only when it was lost.
```tsx
const panel = useRef<HTMLDivElement>(null);
useEffect(() => {
  if (document.activeElement === document.body) panel.current?.focus({ preventScroll: true });
}, [selected, draft]);
<div ref={panel} tabIndex={-1} role="region" aria-label={node ? `Settings of ${node.name}` : 'Steps'} className="focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ocean-500">
```
  Skip it on the first page load. Use the same idea for "Mark as read" in `app/(app)/notifications/page.tsx:76`, which also lost focus.

#### 4. Workflow canvas: a focused step looks exactly like an unfocused one
- **SC:** 2.4.7
- **Where:** `components/workflow/Canvas.tsx:24`. The canvas library sets `outline: none` on focused nodes and only styles its own node types.
- **Evidence** (`misc.cjs`): a picture of the step before and after Tab was byte for byte identical.
- **Fix** in `app/globals.css`:
```css
.react-flow__node:focus-visible { outline: 3px solid #0f6096 !important; outline-offset: 3px; border-radius: 12px; }
```

#### 5. "Add a step" adds a step on the first arrow key press
- **SC:** 3.2.2
- **Where:** `app/(app)/workflows/[id]/page.tsx:224`. Same pattern: `StepSettings.tsx:476` (Connect to) and `:52` (Insert a value).
- **Evidence** (`wf.cjs`): one ArrowDown on the closed list added an "Agent" step at once. "Connect to" made a connection the same way. Opening the list with Space first works as it should.
- **Related:** the workspace switcher (`components/workspace.tsx:95`) changes the workspace and reloads the page content on one ArrowDown.
- **Fix:** separate choosing from doing. Do the same for Connect, Insert and the switcher.
```tsx
const [kind, setKind] = useState<WorkflowStepType>('agent');
<Select aria-label="Kind of step" value={kind} onChange={(e) => setKind(e.target.value as WorkflowStepType)}>…</Select>
<Button variant="secondary" onClick={() => addStep(kind)}>Add step</Button>
```

#### 6. Run status changes are not announced
- **SC:** 4.1.3
- **Where:** `app/(app)/runs/[id]/page.tsx:151-153`; also the step counter in `components/workflow/WorkflowRun.tsx:36` and `components/TeamPlan.tsx`
- **Evidence** (`status.cjs`): a run was changed from running to completed. The new status and the answer appeared, all outside any live region. Only failed runs are covered, through `role="alert"` at line 176.
- **Fix:** `<span role="status" data-testid="run-status"><span className="sr-only">Run status: </span><StatusBadge status={run.status} /></span>`
- `manual`: with NVDA and Firefox, expect to hear "Run status: completed" once.

#### 7. Errors from confirm dialogs appear behind the dialog
- **SC:** 3.3.1, 4.1.3
- **Where, tested:** `components/Chat.tsx:249` with the dialogs at `:267` and `:292`
- **Where, same pattern by reading only:**
  - `app/(app)/knowledge/page.tsx:264` and `:325`
  - `app/(app)/memory/page.tsx:161` and `:202`
  - `app/(app)/mcp/page.tsx:242` and `:360`
  - `app/(app)/integrations/page.tsx:133` and `:256`
  - Workflow delete, `app/(app)/workflows/[id]/page.tsx:209`: shows the error only when no dialog is open
- **Evidence** (`p3.cjs`): with a faked 500 error on "Delete chat", the message is in the page behind the dialog. It is missing from the accessibility tree and not visible on screen. To everyone it looks as if nothing happened.
- **Fix:** add `error?: string | null` to `ConfirmDialog` (`ui.tsx:393`), show it inside the dialog, and pass `error={action.error}` everywhere. Do not show the page banner while a dialog is open. This also fixes finding 11. For the Rename dialog, add the same line inside the `Modal`.
```tsx
{error && <p role="alert" className="mt-3 text-sm font-medium text-rose-700">{error}</p>}
```

### MEDIUM

#### 8. `/runs` scrolls sideways at 320 px
- **SC:** 1.4.10
- **Where:** `components/ui.tsx:114` (`shrink-0`), seen in `app/(app)/runs/page.tsx:66-102`
- **Evidence** (`reflow.cjs 320`): the page is 367 px wide; the two filters stick out of the card. The other 26 routes fit. Wide tables are allowed to scroll.
- **Fix:** in `CardHeader`, use `<div className="min-w-0 max-w-full">{action}</div>`.

#### 9. Field borders and ghost focus ring are too faint
- **SC:** 1.4.11
- **Where:** `ui.tsx:185` (`border-slate-300`), `ui.tsx:52` (`ring-slate-400`)
- **Evidence** (computed):
  - Field border on white is 1.48:1. Empty fields such as the chat message have no other visible edge.
  - The ghost button ring is 2.56:1.
  - The field focus border is 3.30:1 and passes, but its glow is only 1.24:1.
- **Fix:** `border-slate-500` (4.76:1), `focus:ring-ocean-600` without `/20`, and `focus-visible:ring-ocean-600` for ghost buttons.

#### 10. The selected filter is shown by a very weak colour change
- **SC:** 1.4.1, 1.4.11
- **Where:** `app/(app)/approvals/page.tsx:113`, `app/login/page.tsx:130` and `:146`
- **Evidence:** the approvals background is 1.08:1 and selected versus unselected text is 1.11:1. On login the background is 1.10:1. `aria-pressed` is correct, so only sighted users are affected.
- **Fix:** `'bg-ocean-700 text-white'` for the selected button, or add a 2 px underline in `ocean-700`.

#### 11. Error texts in delete and cancel dialogs are not announced
- **SC:** 4.1.3 (by reading)
- **Where:**
  - `app/(app)/agents/page.tsx:616`, `projects/page.tsx:262`, `projects/[id]/page.tsx:321`, `runs/[id]/page.tsx:538`, `workspace/page.tsx:253`, `models/page.tsx:70`
  - `components/AiConnections.tsx:209`, `Retention.tsx:113`, `RunFiles.tsx:35`
- **Fix:** add `role="alert"`, or use the new `error` prop from finding 7.

#### 12. New approvals, unread counts and filter results are silent
- **SC:** 4.1.3
- **Where:** `components/AppShell.tsx:215-226`, `app/(app)/runs/page.tsx:107`, `app/(app)/approvals/page.tsx:123`
- **Evidence** (`status.cjs`): counts were changed from 0 to 3 and from 1 to 4. Both changed outside live regions. The same applies to filter results.
- **Fix:** one hidden region in the shell, and one result line per list.
```tsx
<p role="status" className="sr-only">{pendingApprovals > 0 ? `${pendingApprovals} approvals waiting` : ''}</p>
<p role="status" className="sr-only">{runs ? `${runs.length} runs` : ''}</p>
```

#### 13. Focus is lost after following a link inside the page
- **SC:** 2.4.3
- **Where:** `components/AppShell.tsx:113-115` and `:289`; `components/Chat.tsx:132`
- **Evidence** (`route.cjs`): opening a run from the table and starting a new chat both left focus on BODY. Links in the side menu keep focus, which is good. Next.js puts each new page title in a live region, but for a run it says "Agent run", not the run's name.
- **Fix:** put `id="main" tabIndex={-1} ref={main}` on `<main>`, then:
```tsx
const first = useRef(true);
useEffect(() => {
  if (first.current) { first.current = false; return; }
  if (document.activeElement === document.body) main.current?.focus({ preventScroll: true });
}, [pathname]);
```
  For a chat just started, focus the message field instead.

#### 14. Required fields and the password rule are not stated
- **SC:** 3.3.2
- **Where:** `app/(app)/tasks/new/page.tsx:243-267`, `app/login/page.tsx:177-187`
- **Evidence:** an empty submit says "Title is required" and "Instructions are required", but nothing says so before, and there is no `required` or `aria-required`. "At least 8 characters" is only a placeholder that disappears, and it also shows on the sign-in form.
- **Fix:** add `required` to those inputs and a `required` prop on `Field` that adds " (required)" to the label. On login: `hint={mode === 'register' ? 'At least 8 characters.' : undefined}` and no placeholder.

#### 15. Many buttons have the same name
- **SC:** 2.4.6 (strict failure is debatable; the effect is real)
- **Where:** `app/(app)/agents/page.tsx:334-356`, `approvals/page.tsx:174-177`, `projects/page.tsx`, `mcp/page.tsx`, `dashboard/page.tsx:215`, `components/AiConnections.tsx`
- **Evidence** (`dialog.cjs`): 64 each of "Edit", "Delete", "Disable" and "Duplicate" on Agents; 13 "Delete" on Projects; 2 "Approve" on Approvals; 12 "Open run" on Overview. A button list in a screen reader cannot tell them apart.
- **Fix:** copy the pattern already used in Knowledge: `Approve<span className="sr-only"> {approvalName(approval.toolName)}, {approval.run?.taskTitle}</span>`.

#### 16. Moving a single step needs dragging or the keyboard
- **SC:** 2.5.7
- **Where:** `components/workflow/Canvas.tsx:116-125`
- **Evidence:** arrow keys move a step and the move is announced, and "Arrange" places all steps. But a person who uses a pointer and cannot drag has no way to move one step.
- **Fix:** add four small buttons (Move left, right, up, down) in `StepSettings` that change `node.position` by 20.

### RECOMMENDATIONS (no clear SC failure, but worth doing)

- **Skip link (Medium).** There is none, and 26 Tabs come before the content on every page. Landmarks and headings may satisfy SC 2.4.1 formally, but that does not help a sighted keyboard user. Add as the first element in `AppShell.tsx:166`:
  `<a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-lg focus:bg-white focus:px-4 focus:py-2 focus:ring-2 focus:ring-ocean-700">Skip to content</a>`
- **Backspace deletes a step from anywhere (Medium).** `Canvas.tsx:120`. With a step selected and focus on the "Details" button, Backspace went from 3 steps to 2. Nothing is announced, but Undo works. Set `deleteKeyCode={null}` and handle Delete only when `event.target.closest('.react-flow__node')` is true.
- **Charts are empty in forced colours (Medium).** Checked in Usage and Overview with Chromium's emulation: bars and legend squares disappear. The value line and the table still work. `BarChart.tsx:70` and `:113`: add `forced-color-adjust-none`. Do the same for the bar in `Meter` (`ui.tsx:454`) and the dot in `StatusBadge.tsx:76`.

### LOW

- **2.4.2:** `/login`, `/invite` and the 404 page are all titled "OrchestAI". Set `document.title = 'Sign in | OrchestAI'` and so on.
- **1.4.11:** workflow lines are 2.45:1 (`Canvas.tsx:101`). Change `#94a3b8` to `#64748b` (4.55:1).
- **1.3.1:** "Available tools" in the agent dialog is a plain paragraph (`agents/page.tsx:480`). Use `<fieldset><legend>`, as Skills does below it.
- **1.4.1:** links inside sentences differ only by colour (1.13:1) and slightly heavier text (`approvals/page.tsx:153`, `runs/[id]/page.tsx:259`). Add `underline`.
- **Preference:** `autoFocus` in the agent dialog has no effect, because the dialog puts focus on "Close dialog" (`ui.tsx:326`). After `showModal()`, call `dialog.querySelector<HTMLElement>('[data-autofocus]')?.focus()`. Also link the description with `aria-describedby`.
- **Preference:** with `prefers-reduced-motion`, the status dot on a running run still pulses without end (`StatusBadge.tsx:42`). Use `motion-safe:animate-pulse`. By reading, the spinner and skeletons have no reduced form either (`ui.tsx:29`, `:282`).

### What is good

- **Dialogs** are native `<dialog>` with `showModal()`. Focus never reached the page behind, Escape and Cancel work, and focus returned to the opener, even in the chained Details then Delete case.
- **Chat** uses `role="log"`: my message, "Working on it" and the answer all landed in it. Enter keeps focus in the message field.
- **Form errors** are linked with `aria-describedby`, `aria-invalid` and `role="alert"`. Login fields have correct `autocomplete`.
- **Workflow editor** has a real alternative to dragging for connections, a readable step list, and "Saving" and "Saved" in a status region.
- **Charts** work with arrow keys, give full values as text, and have a table. Bars are 4.70 to 5.02:1 on white.
- **Structure:** every signed-in page checked has one `h1`, `aria-current` in the menu, and a title that updates. No unnamed buttons or links were found on 18 routes.

### Not tested

- **Screen readers: not tested by a person.** Please check with NVDA and Firefox, and VoiceOver and Safari:
  - the chat log, and dialog titles when they open
  - the chart (`role="slider"`), which should read the day and its numbers on each arrow key
  - moving a workflow step with the arrow keys
  - whether NVDA browse mode blocks the canvas arrow keys
- Firefox, Safari, real Windows High Contrast, real phones, voice control and switch devices.
- Real approvals, a real running workflow, and the GitHub, OAuth and accepted-invite flows.
- Focus stops were counted one by one on login, Overview, New task, Approvals, the agent and approval dialogs, and the editor. Other pages had automatic checks only.
- Text-only 200% enlargement at 1280 px makes 11 of 27 pages scroll sideways by 7 to 181 px. In the pages I viewed, nothing was cut off, and normal browser zoom is fine, so I did not count it as a failure.

### Suggested order

1. `ui.tsx`: findings 2, 7, 8, 9 and 11. One file, many pages.
2. `AppShell.tsx`: findings 1, 12 and 13, plus the skip link.
3. Workflow editor: findings 3, 4, 5 and 16, plus Backspace.
4. `runs/[id]/page.tsx`: finding 6. Then the rest.

To keep it fixed, add Playwright tests for what axe cannot see: no off-screen focus stop at 640 px, `document.activeElement` is not BODY after Send, Approve or opening a step, and no sideways scroll at 320 px on all routes.
