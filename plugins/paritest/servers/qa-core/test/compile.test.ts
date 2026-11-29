import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { compilePlaywright, locatorExpr, templateExpr, tracedLocatorExpr } from '../src/compile/playwright.js';
import type { Spec } from '../src/spec/types.js';
import { fixture } from './helpers.js';

const example = (f: string) => parse(readFileSync(path.join(import.meta.dirname, '..', '..', '..', '..', '..', 'examples', 'specs', f), 'utf8')) as Spec;

describe('compilePlaywright', () => {
  it('compiles the example specs (snapshots)', () => {
    expect(compilePlaywright(example('login.yaml'), { baseUrl: 'http://localhost:8081', source: { runId: 'run_x', hash: 'abcdef0123456789' } })).toMatchSnapshot();
    expect(compilePlaywright(example('paywall.yaml'), { baseUrl: 'http://localhost:8099' })).toMatchSnapshot();
  });

  it('maps spec locators in paritest priority order', () => {
    expect(locatorExpr({ testId: 'a', text: 'b' })).toBe('page.getByTestId("a")');
    expect(locatorExpr({ accessibilityLabel: 'Email' })).toBe('page.getByLabel("Email", { exact: true })');
    expect(locatorExpr({ role: 'button', name: 'Log in' })).toBe('page.getByRole("button", { name: "Log in", exact: true })');
    expect(locatorExpr({ text: "It's" })).toBe('page.getByText("It\'s", { exact: true })');
  });

  it('reuses locators a runner traced, but not snapshot refs', () => {
    expect(tracedLocatorExpr("getByTestId('x')")).toBe("page.getByTestId('x')");
    expect(tracedLocatorExpr('[data-testid=x]')).toBe('page.locator("[data-testid=x]")');
    expect(tracedLocatorExpr('e12')).toBeUndefined();
  });

  it('turns templates into runtime expressions and embeds values safely', () => {
    const spec = parse(fixture('paywall-monthly.yaml')) as Spec;
    expect(templateExpr('{{web.baseUrl}}/login', spec)).toBe('BASE_URL + "/login"');
    expect(templateExpr('qa+{{run_id}}@x.com', spec)).toBe('"qa+" + RUN_ID + "@x.com"');
    expect(templateExpr('{{user.email}}', spec)).toBe('("qa+" + RUN_ID + "@example.com")');
    expect(templateExpr('"; process.exit(1); "', spec)).toBe('"\\"; process.exit(1); \\""');
  });

  it('keeps going after a step marked on_fail: continue', () => {
    const spec = parse(fixture('paywall-monthly.yaml')) as Spec;
    spec.steps[1]!.on_fail = 'continue';
    const src = compilePlaywright(spec, { baseUrl: 'http://x' });
    expect(src).toContain('paritest:step-failed:read-plans');
    expect(src.match(/try \{/g)).toHaveLength(1);
  });
});

describe('compileMaestro', () => {
  it('compiles the login example to a Maestro flow (snapshot) with per-step screenshots', async () => {
    const { compileMaestro, regexLiteral, maestroSelector } = await import('../src/compile/maestro.js');
    const flow = compileMaestro(example('login.yaml'), { appId: 'com.paritest.demo' });
    expect(flow).toMatchSnapshot();
    const { parseAllDocuments } = await import('yaml');
    const [config, commands] = parseAllDocuments(flow).map((d) => d.toJS());
    expect(config).toEqual({ appId: 'com.paritest.demo', name: 'login-valid-credentials' });
    const ios = compileMaestro(example('login.yaml'), { appId: 'com.paritest.demo', platform: 'ios' });
    expect(ios).not.toContain('hideKeyboard');
    expect(flow).toContain('hideKeyboard');
    expect(commands[0]).toEqual({ launchApp: { clearState: true } });
    expect((commands as unknown[]).filter((c) => typeof c === 'object' && c !== null && 'takeScreenshot' in c)).toHaveLength(5);
    expect(regexLiteral('$4.99 / month')).toBe('\\$4\\.99 / month');
    expect(maestroSelector({ testId: 'a.b' })).toEqual({ id: 'a\\.b' });
  });
});
