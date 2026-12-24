import { Component, signal, viewChild, ChangeDetectionStrategy } from '@angular/core';
const ThemeKey = '__theme';
@Component({
  selector: 'app-theme-controller',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './component.html',
})
export class ThemeControllerNFCC {
  static __version = 2;
  templateRef = viewChild.required('templateRef');
  value$ = signal(
    typeof localStorage !== 'undefined' ? localStorage.getItem(ThemeKey) === '1' : undefined,
  );

  valueChange(_event: any) {
    this.value$.update((a) => !a);
    localStorage.setItem(ThemeKey, this.value$() ? '1' : '0');
  }
}
