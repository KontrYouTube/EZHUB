import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readFileSync, existsSync } from 'node:fs';
import type { Theme } from '@clubshell/contracts';
import { resolveAppearance } from './appearance.ts';
import { contrastRatio, onColor } from './colors.ts';

const load = (name: string): Theme => JSON.parse(readFileSync(new URL(`../../../../config/themes/${name}.json`,import.meta.url),'utf8')) as Theme;
const base=load('default');
const themePairs = [
  ['default','obsidian','#0B0D12','#9BAEFF'],
  ['light','light','#F4F7FC','#255CE5'],
  ['neon','neon','#090713','#43E8F5'],
] as const;
describe('synchronized EZHUB kit appearance',()=>{
  for(const [name, kit, background, accent] of themePairs) {
    it(name+' selects the exact kit palette, matching distinct logo and background',()=>{
      const before={...load(name),wallpaper:'club-image.png',animations:false};
      const actual=resolveAppearance(before,'club');
      assert.equal(actual.kit?.id,kit);
      assert.equal(actual.theme.name,before.name);
      assert.equal(actual.theme.wallpaper,before.wallpaper);
      assert.equal(actual.theme.animations,false);
      const c=actual.theme.colors;
      assert.equal(c.bg,background);
      assert.equal(c.primary,accent);
      assert.equal(c.accent,accent);
      assert.equal(actual.kit?.logoPath,`/ezhub-theme/ezhub-${kit}.svg`);
      assert.equal(actual.kit?.backgroundPath,`/ezhub-theme/${kit}-3840x2160.png`);
      for(const asset of [actual.kit?.logoPath,actual.kit?.backgroundPath]) {
        assert.ok(asset && existsSync(new URL(`../../public${asset}`,import.meta.url)), `Missing asset ${asset}`);
      }
      for(const text of [c.text,c.muted,c.danger,c.success]){
        assert.ok(contrastRatio(text,c.bg)>=4.5);
        assert.ok(contrastRatio(text,c.surface)>=4.5);
      }
      assert.ok(contrastRatio(onColor(c.primary,c.bg),c.primary)>=4.5);
    });
  }
  it('quick appearance switch uses the real themed pair without rewriting selected base theme',()=>{
    const neon=load('neon');
    const dark=resolveAppearance(neon,'dark');
    const light=resolveAppearance(neon,'light');
    assert.equal(dark.kit?.id,'obsidian');
    assert.equal(dark.theme.name,'neon');
    assert.equal(light.kit?.id,'light');
    assert.equal(light.theme.name,'neon');
    assert.equal(resolveAppearance(neon,'club').kit?.id,'neon');
  });
  it('preserves explicitly configured admin accent in built-in club mode, including contrasting buttons',()=>{
    const customAccent='#071C7A';
    const actual=resolveAppearance(base,'club',customAccent);
    assert.equal(actual.kit?.id,'obsidian');
    assert.equal(actual.theme.colors.primary,'#9BAEFF');
    assert.equal(actual.theme.colors.accent,customAccent);
    assert.equal(actual.accentOverride,customAccent);
    assert.ok(contrastRatio(onColor(customAccent,actual.theme.colors.bg),customAccent)>=4.5);
  });
  it('ignores every auto-injected legacy server accent when locally selecting any built-in kit',()=>{
    // The legacy club payload carries only a single accent and not its source theme.
    for(const [name] of themePairs) {
      for(const legacy of ['#9adfff','#0369A1','#F0ABFC']) {
        const theme=load(name);
        const actual=resolveAppearance(theme,'club',legacy);
        assert.equal(actual.theme.colors.accent,actual.kit?.colors.accent);
        assert.equal(actual.accentOverride,null);
      }
    }
  });
  it('quick local appearance still uses its exact palette; custom club themes retain valid overrides',()=>{
    const local=resolveAppearance(base,'light','#FF0044');
    assert.equal(local.theme.colors.accent,'#255CE5');
    assert.equal(local.accentOverride,null);
    const club=resolveAppearance({...base,name:'custom'},'club','#FF0044');
    assert.equal(club.theme.colors.accent,'#FF0044');
    assert.equal(club.accentOverride,'#FF0044');
  });
  it('club mode preserves a non-standard custom palette verbatim',()=>{
    const custom={...base,name:'custom',colors:{...base.colors,bg:'#100012',accent:'#EE00FF'},blur:18};
    const result=resolveAppearance(custom,'club');
    assert.strictEqual(result.theme,custom);
    assert.equal(result.kit,null);
  });
});