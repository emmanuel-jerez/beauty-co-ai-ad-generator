import { Check, Moon, Sun, Monitor } from "lucide-react";
import clsx from "clsx";
import React from "react";
import type { Theme, ThemeToggleProps } from "./ThemeToggle.types";
import { useThemePreference } from "./hooks/useThemePreference";

const THEME_OPTIONS: { value: Theme; label: string; icon: typeof Sun }[] = [
  { value: "light", label: "Light", icon: Sun },
  { value: "system", label: "System", icon: Monitor },
  { value: "dark", label: "Dark", icon: Moon },
];

const NEXT_THEME: Record<Theme, Theme> = {
  light: "system",
  system: "dark",
  dark: "light",
};

const PREVIOUS_THEME: Record<Theme, Theme> = {
  light: "dark",
  system: "light",
  dark: "system",
};

interface ThemeOptionProps {
  readonly icon: typeof Sun;
  readonly isActive: boolean;
  readonly label: string;
  readonly onKeyboardSelect: (
    event: React.KeyboardEvent<HTMLButtonElement>,
    value: Theme,
  ) => void;
  readonly onSelect: (value: Theme) => void;
  readonly registerButton: (
    value: Theme,
    button: HTMLButtonElement | null,
  ) => void;
  readonly value: Theme;
}

function nextThemeForKey(currentTheme: Theme, key: string): Theme | null {
  switch (key) {
    case "ArrowRight":
    case "ArrowDown":
      return NEXT_THEME[currentTheme];
    case "ArrowLeft":
    case "ArrowUp":
      return PREVIOUS_THEME[currentTheme];
    case "Home":
      return "light";
    case "End":
      return "dark";
    default:
      return null;
  }
}

export function ThemeToggle({
  isVisible,
}: ThemeToggleProps): React.ReactElement | null {
  const { theme, selectTheme } = useThemePreference();
  const optionButtons = React.useRef<Record<Theme, HTMLButtonElement | null>>({
    light: null,
    system: null,
    dark: null,
  });

  const registerButton = React.useCallback(
    (value: Theme, button: HTMLButtonElement | null): void => {
      optionButtons.current[value] = button;
    },
    [],
  );

  const handleKeyboardSelect = React.useCallback(
    (
      event: React.KeyboardEvent<HTMLButtonElement>,
      currentTheme: Theme,
    ): void => {
      const nextTheme: Theme | null = nextThemeForKey(currentTheme, event.key);
      if (nextTheme === null) return;

      event.preventDefault();
      selectTheme(nextTheme);
      optionButtons.current[nextTheme]?.focus();
    },
    [selectTheme],
  );

  if (!isVisible) return null;

  return (
    <div
      role="radiogroup"
      aria-label="Theme"
      aria-orientation="horizontal"
      className="flex items-center gap-0.5 rounded-lg border border-border bg-muted p-0.5"
    >
      {THEME_OPTIONS.map((option) => {
        const isActive = theme === option.value;
        return (
          <ThemeOption
            key={option.value}
            icon={option.icon}
            isActive={isActive}
            label={option.label}
            onKeyboardSelect={handleKeyboardSelect}
            onSelect={selectTheme}
            registerButton={registerButton}
            value={option.value}
          />
        );
      })}
    </div>
  );
}

function ThemeOption({
  icon: Icon,
  isActive,
  label,
  onKeyboardSelect,
  onSelect,
  registerButton,
  value,
}: ThemeOptionProps): React.ReactElement {
  const handleClick = (event: React.MouseEvent<HTMLButtonElement>): void => {
    // Pointer input already selects on pointer-down for immediate feedback.
    // Keyboard and assistive activation synthesize a detail-zero click.
    if (event.detail === 0) onSelect(value);
  };

  return (
    <button
      ref={(button) => registerButton(value, button)}
      type="button"
      role="radio"
      aria-checked={isActive}
      aria-label={`${label} theme`}
      tabIndex={isActive ? 0 : -1}
      onClick={handleClick}
      onKeyDown={(event) => onKeyboardSelect(event, value)}
      onPointerDown={() => onSelect(value)}
      className={clsx(
        "inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-1.5 text-xs font-medium transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
        {
          "bg-background text-foreground shadow-sm ring-1 ring-border":
            isActive,
          "text-muted-foreground hover:text-foreground": !isActive,
        },
      )}
    >
      <Icon aria-hidden="true" className="size-3.5" />
      <span>{label}</span>
      <Check
        aria-hidden="true"
        className={clsx("size-3", {
          visible: isActive,
          invisible: !isActive,
        })}
      />
    </button>
  );
}
