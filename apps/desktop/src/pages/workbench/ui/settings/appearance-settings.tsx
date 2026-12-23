import { SettingInput, type Range } from './setting-input'
import type { EditorPatch, Settings, SettingsLayer } from '../../model/settings'
import { ChoiceButton } from '../command-palette/command-palette'
import { SettingsSwitch } from './settings-switch'

const whitespace = ['none', 'selection', 'trailing', 'all'] as const
const cursors = ['block', 'underline', 'bar'] as const
const choices = (values: readonly string[]) =>
  values.map((id) => ({ id, name: id[0].toUpperCase() + id.slice(1) }))

/** Controls shared by the Editor and Terminal groups. Only editor behavior
 * can be overridden by a workspace or project. */
export function appearanceSettings(
  prefix: string,
  settings: Settings,
  layers: SettingsLayer[],
  change: (next: Settings) => Promise<boolean>,
  report: (error: unknown) => void,
) {
  function field(
    key:
      | 'editorFontFamily'
      | 'editorFontSize'
      | 'editorLineHeight'
      | 'editorTabSize'
      | 'terminalFontFamily'
      | 'terminalFontSize'
      | 'terminalLineHeight'
      | 'terminalScrollback',
    label: string,
    hint: string,
    placeholder: string,
    range?: Range,
  ) {
    const id = prefix + key
    return {
      label,
      hint,
      showHint: true,
      inputId: id,
      control: (
        <SettingInput
          id={id}
          label={label}
          range={range}
          value={settings[key]}
          placeholder={placeholder}
          save={(value) => void change({ ...settings, [key]: value })}
        />
      ),
    }
  }
  function overrides(
    key: keyof EditorPatch,
    label: string,
    options: { id: string; name: string }[],
  ) {
    const editable = layers.filter((layer) => layer.setEditor)
    return {
      overridesLabel: 'Workspace and project ' + label,
      overrides:
        editable.length > 0 &&
        editable.map((layer) => {
          const value = layer.editor?.[key]
          return (
            <div key={layer.id} className="contents">
              <span className="min-w-0 text-ui wrap-anywhere">
                {layer.label}
              </span>
              <ChoiceButton
                className="w-full"
                label={layer.label + ' ' + label}
                value={String(value ?? '')}
                options={[{ id: '', name: 'Inherit' }, ...options]}
                choose={(next) => {
                  const parsed =
                    next === ''
                      ? undefined
                      : key === 'editorWordWrap'
                        ? next === 'true'
                        : key === 'editorTabSize'
                          ? Number(next)
                          : next
                  void layer.setEditor?.({ [key]: parsed }).catch(report)
                }}
              />
            </div>
          )
        }),
    }
  }
  const wrapId = prefix + 'wrap'
  return {
    editorFontFamily: field(
      'editorFontFamily',
      'Editor font family',
      'Use a font name or a comma-separated list of fonts.',
      'Default monospace',
    ),
    editorFontSize: field(
      'editorFontSize',
      'Editor font size',
      'Pixels, from 10 to 32.',
      '13',
      [10, 32],
    ),
    editorLineHeight: field(
      'editorLineHeight',
      'Editor line height',
      'A multiple of the font size, from 1 to 2.5.',
      'Default',
      [1, 2.5, true],
    ),
    editorWordWrap: {
      label: 'Word wrap',
      hint: 'Fit long lines to the width of the editor.',
      showHint: true,
      compact: true,
      inputId: wrapId,
      control: (
        <SettingsSwitch
          id={wrapId}
          checked={settings.editorWordWrap ?? false}
          onCheckedChange={(checked) =>
            void change({ ...settings, editorWordWrap: checked })
          }
        />
      ),
      ...overrides('editorWordWrap', 'word wrap', [
        { id: 'true', name: 'On' },
        { id: 'false', name: 'Off' },
      ]),
    },
    editorTabSize: {
      ...field(
        'editorTabSize',
        'Tab size',
        'Columns, from 1 to 8. Reset to detect indentation from the file.',
        'Auto',
        [1, 8],
      ),
      ...overrides(
        'editorTabSize',
        'tab size',
        choices(Array.from({ length: 8 }, (_, i) => String(i + 1))),
      ),
    },
    editorWhitespace: {
      label: 'Show whitespace',
      hint: 'Mark spaces and tabs in the editor.',
      showHint: true,
      control: (
        <ChoiceButton
          label="Show whitespace"
          value={settings.editorWhitespace ?? 'none'}
          options={choices(whitespace)}
          choose={(next) =>
            void change({
              ...settings,
              editorWhitespace: whitespace.find((v) => v === next),
            })
          }
        />
      ),
      ...overrides('editorWhitespace', 'whitespace', choices(whitespace)),
    },
    terminalFontFamily: field(
      'terminalFontFamily',
      'Terminal font family',
      'Use a fixed-width font for the terminal grid.',
      'Default monospace',
    ),
    terminalFontSize: field(
      'terminalFontSize',
      'Terminal font size',
      'Pixels, from 10 to 32.',
      '13',
      [10, 32],
    ),
    terminalLineHeight: field(
      'terminalLineHeight',
      'Terminal line height',
      'A multiple of the font size, from 1 to 2.',
      '1.2',
      [1, 2, true],
    ),
    terminalScrollback: field(
      'terminalScrollback',
      'Terminal scrollback',
      'Keep from 500 to 50000 lines. Reducing this limit drops older lines.',
      '5000',
      [500, 50000],
    ),
    terminalCursorStyle: {
      label: 'Terminal cursor style',
      hint: 'The cursor stays steady.',
      showHint: true,
      control: (
        <ChoiceButton
          label="Terminal cursor style"
          value={settings.terminalCursorStyle ?? 'block'}
          options={choices(cursors)}
          choose={(next) =>
            void change({
              ...settings,
              terminalCursorStyle: cursors.find((v) => v === next),
            })
          }
        />
      ),
    },
  }
}
