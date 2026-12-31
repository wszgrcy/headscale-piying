import { Component } from '@angular/core';
import { TestBed, ComponentFixture } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { FormsModule } from '@angular/forms';
import { OverlayModule } from '@angular/cdk/overlay';
import { OverlaySelect } from './component';

@Component({
  standalone: true,
  imports: [OverlayModule, OverlaySelect],
  template: `<overlay-select [options]="opts" [clearOnCommit]="true" [accept]="gate" />`,
})
class Host {
  opts = ['tcp', 'udp', 'icmp'];
  /** gate: rejects icmp, exercising the rejection path */
  gate = (v: string) => v !== 'icmp';
}

/** Value-bound field (no clearOnCommit): the model can stay unchanged, so the view must keep the committed value */
@Component({
  standalone: true,
  imports: [OverlayModule, OverlaySelect, FormsModule],
  template: `<overlay-select [options]="opts" [ngModel]="value" />`,
})
class ValueHost {
  opts = ['10.0.0.0/24', '192.168.1.1'];
  value = '192.168.1.1';
}

describe('OverlaySelect', () => {
  let fixture: ComponentFixture<Host>;
  let input: HTMLInputElement;
  let select: OverlaySelect;
  let received: string | undefined;

  const panelOptions = () =>
    Array.from(document.querySelectorAll<HTMLElement>('[data-overlay-option]'));
  const isOpen = () => panelOptions().length > 0;
  const activeLabel = () =>
    document.querySelector('[data-active="true"]')?.textContent?.trim() ?? null;

  const key = (k: 'ArrowDown' | 'ArrowUp' | 'Enter' | 'Escape') => {
    const keyCode = { ArrowDown: 40, ArrowUp: 38, Enter: 13, Escape: 27 }[k];
    input.dispatchEvent(new KeyboardEvent('keydown', { key: k, keyCode, bubbles: true }));
    fixture.detectChanges();
  };

  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [Host] });
    fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    input = fixture.debugElement.query(By.css('input')).nativeElement;
    select = fixture.debugElement.query(By.directive(OverlaySelect)).componentInstance;
    received = undefined;
    select.registerOnChange((v: string) => (received = v));
    // BaseControl.touchedChange calls registered functions directly: form hosts (NgModel/FormControl) always register; tests do the same
    select.registerOnTouched(() => undefined);
    // close leftover overlay panels to avoid interference (each test is isolated)
    document.querySelector('.cdk-overlay-container')?.remove();
  });

  it('focusing expands the panel; Enter commits the highlighted/typed value through the accept gate and onChange', () => {
    input.focus();
    fixture.detectChanges();
    expect(isOpen()).toBe(true);
    expect(panelOptions().length).toBe(3);

    // free-text commit: emits the chosen value via CVA, clearOnCommit only clears the input
    input.value = 'tcp';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    key('Enter');
    expect(received).toBe('tcp');
    expect(isOpen()).toBe(false);

    // rejected by the gate: form value untouched, text kept
    received = undefined;
    input.value = 'icmp';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    key('Enter');
    expect(received).toBeUndefined();
    expect(input.value).toBe('icmp');
  });

  it('core contested path: after Esc closes (focus still in the input), ArrowDown re-expands and highlights the first item', () => {
    input.focus();
    fixture.detectChanges();
    expect(isOpen()).toBe(true);

    key('Escape');
    expect(isOpen()).toBe(false);
    // panel is closed, but the keyboard event target (focus) is still the input -- this branch is not defensive decoration
    expect(document.activeElement).toBe(input);

    key('ArrowDown');
    expect(isOpen()).toBe(true);
    expect(document.activeElement).toBe(input); // focus did not jump into the panel
    expect(activeLabel()).toBe('tcp'); // first item highlighted (ListKeyManager)

    key('ArrowDown');
    expect(activeLabel()).toBe('udp');
    key('ArrowUp');
    expect(activeLabel()).toBe('tcp');

    // Enter commits the highlighted item
    key('Enter');
    expect(received).toBe('tcp');
    expect(input.value).toBe(''); // clearOnCommit only clears the view
    expect(isOpen()).toBe(false);
  });

  it('ArrowUp while collapsed expands and highlights the last item; no empty panel when there are no candidates', () => {
    input.focus();
    key('Escape');
    key('ArrowUp');
    expect(isOpen()).toBe(true);
    expect(activeLabel()).toBe('icmp');

    // filter to 0 items, collapse, then ArrowDown: panel may open but no item can be activated (the manager is silent on empty lists)
    input.value = 'zzz';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    fixture.detectChanges();
    key('Escape');
    key('ArrowDown');
    expect(select.open()).toBe(true);
    expect(activeLabel()).toBeNull();
  });
});

describe('OverlaySelect (value-bound, clearOnCommit off)', () => {
  let fixture: ComponentFixture<ValueHost>;
  let input: HTMLInputElement;
  let select: OverlaySelect;
  let received: string | undefined;

  const key = (k: 'ArrowDown' | 'Enter') => {
    const keyCode = { ArrowDown: 40, Enter: 13 }[k];
    input.dispatchEvent(new KeyboardEvent('keydown', { key: k, keyCode, bubbles: true }));
    fixture.detectChanges();
  };
  // NgModel writes the model -> view through a resolvedPromise microtask, so the DOM text lands after a flush
  const settled = async () => {
    await fixture.whenStable();
    fixture.detectChanges();
  };

  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [ValueHost] });
    fixture = TestBed.createComponent(ValueHost);
    fixture.detectChanges();
    input = fixture.debugElement.query(By.css('input')).nativeElement;
    select = fixture.debugElement.query(By.directive(OverlaySelect)).componentInstance;
    received = undefined;
    select.registerOnChange((v: string) => (received = v));
    select.registerOnTouched(() => undefined);
    document.querySelector('.cdk-overlay-container')?.remove();
  });

  it('committing a completion keeps the committed value visible when the model write-back is unchanged', async () => {
    // the user filters, picks the option that is already the model value, and the field must not go blank
    input.value = '192';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    fixture.detectChanges();
    key('ArrowDown');
    key('Enter');
    await settled();
    expect(received).toBe('192.168.1.1');
    expect(select.text$()).toBe('192.168.1.1');
    expect(input.value).toBe('192.168.1.1');
  });

  it('committing a completion shows the picked value, not the typed prefix', async () => {
    input.value = '10.0';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    fixture.detectChanges();
    key('ArrowDown');
    key('Enter');
    await settled();
    expect(received).toBe('10.0.0.0/24');
    expect(select.text$()).toBe('10.0.0.0/24');
    expect(input.value).toBe('10.0.0.0/24');
  });
});
