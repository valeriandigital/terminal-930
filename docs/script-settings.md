# Optional script settings layout

Existing scripts keep positional `in0`, `in1`, … keys, flat settings and input values in their legends. Grouping and stable keys are opt-in:

```js
indicator('Session average', { overlay: true, inputsInLegend: false });
const enabled = input('Session', true, { key: 'enabled', group: 'SESSION', inline: 'session' });
const start = input('Start', '09:30', { key: 'start', type: 'time', group: 'SESSION', inline: 'session', hideLabel: true, tooltip: 'Session start (HH:MM)' });
input('Notes', 'First line\nSecond line', { key: 'notes', type: 'textarea', group: 'NOTES' });
plot(enabled ? ta.sma(close, 20) : NaN, { editable: false });
```

- `group` headings and `inline` rows follow first declaration order. Inline ids are scoped to their group; rows wrap in narrow windows. Without either option the panel stays flat.
- Selects render as a custom dropdown (button plus a menu of the declared options) for scripts and built-ins alike; the saved value stays the option id. Per-field `when` (show only while another setting holds a value) and `optionHints` (a subtitle per option) are built-in-only for now: script metadata is sanitized without them.
- `key` must match `/^[A-Za-z][A-Za-z0-9_]{0,47}$/`, be unique (including generated positional keys), and not be `constructor` or `prototype`. A key keeps its saved value when declarations are reordered. Old positional values are **not** migrated to newly keyed settings; changing/removing a key discards its old override on the next run.
- `hideLabel: true` hides only the visual label: descriptive titles remain accessible. `tooltip` supplies plain-text help. Group names, inline ids and tooltips are limited to 60, 40 and 240 characters respectively.
- `type: 'time'` uses a minute-precision `HH:MM` value (`00:00`–`23:59`), not a date or timezone conversion. `type: 'textarea'` preserves newlines. Text/textarea values are limited to 1000 characters; the existing 100-input limit is unchanged. The existing native `type: 'color'` still requires `#RRGGBB`.
- `indicator(..., { inputsInLegend: false })` omits input values from the legend. `plot(..., { editable: false })` hides that plot's color setting, not the plot itself. Both controls are opt-in; old plots remain editable.
- Valid edits rerun and persist through the existing workspace path; incomplete/invalid edits keep the last valid value. Defaults clears script overrides. Tab/Shift+Tab wrap within settings, Escape/Done return focus to the trigger, and resizing repositions the panel inside the viewport.
