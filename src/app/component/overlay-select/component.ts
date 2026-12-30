import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  OnDestroy,
  computed,
  forwardRef,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import { FormsModule, NG_VALUE_ACCESSOR } from '@angular/forms';
import { FocusKeyManager, type FocusableOption } from '@angular/cdk/a11y';
import { BaseControl } from '@piying/view-angular';
import {
  CdkConnectedOverlay,
  CdkOverlayOrigin,
  type ConnectedPosition,
} from '@angular/cdk/overlay';
import { ENTER, ESCAPE } from '@angular/cdk/keycodes';

interface ComboItem extends FocusableOption {
  value: string;
  getLabel(): string;
}

@Component({
  selector: 'overlay-select',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, CdkOverlayOrigin, CdkConnectedOverlay],
  providers: [
    { provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => OverlaySelect), multi: true },
  ],
  templateUrl: './component.html',
  styleUrls: ['./component.css'],
})
export class OverlaySelect extends BaseControl implements OnDestroy {
  readonly options = input<readonly string[]>([]);
  readonly placeholder = input('');
  readonly title = input('');
  readonly minWidth = input<number | string>(120);
  readonly freeText = input(true);
  readonly clearOnCommit = input(false);
  readonly accept = input<(value: string) => boolean>(() => true);
  readonly text$ = signal('');
  readonly open = signal(false);

  readonly positions: ConnectedPosition[] = [
    { originX: 'start', originY: 'bottom', overlayX: 'start', overlayY: 'top', offsetY: 2 },
    { originX: 'start', originY: 'top', overlayX: 'start', overlayY: 'bottom', offsetY: -2 },
  ];

  private readonly panel = viewChild<ElementRef<HTMLDivElement>>('panel');

  readonly filtered$$ = computed<string[]>(() => {
    const t = this.text$().toLowerCase();
    const opts = this.options();
    return t ? opts.filter((o) => o.toLowerCase().includes(t)).slice() : opts.slice();
  });

  #focus = () =>
    queueMicrotask(() =>
      this.panel()
        ?.nativeElement.querySelector('[data-active="true"]')
        ?.scrollIntoView({ block: 'nearest' }),
    );
  private readonly keyItems = computed<ComboItem[]>(() => {
    return this.filtered$$().map((value) => ({ value, getLabel: () => value, focus: this.#focus }));
  });

  protected readonly keyManager = new FocusKeyManager<ComboItem>(this.keyItems, inject(Injector))
    .withWrap()
    .withHomeAndEnd(true);

  constructor() {
    super();
    this.keyManager.tabOut.subscribe(() => this.close());
  }

  ngOnDestroy(): void {
    this.keyManager.destroy();
  }

  /** Sync the view text when the model is written externally; the CVA quartet is provided by BaseControl */
  override writeValue(value: string | null): void {
    super.writeValue(value);
    this.text$.set(value ?? '');
  }

  openPanel(): void {
    if (this.disabled$()) return;
    this.open.set(true);
    this.keyManager.updateActiveItem(-1);
  }

  close(): void {
    this.open.set(false);
    this.keyManager.updateActiveItem(-1);
  }

  onTextChange(value: string): void {
    this.text$.set(value.trim());
    this.open.set(true);
    this.keyManager.updateActiveItem(-1);
    this.touchedChange();
  }

  commit(value: string): void {
    if (!value) return;
    if (!this.accept()(value)) return;
    if (this.clearOnCommit()) {
      this.text$.set('');
    }
    this.valueAndTouchedChange(value);
    this.close();
  }

  onKeydown(ev: KeyboardEvent): void {
    ev.stopPropagation();
    this.keyManager.onKeydown(ev);
    if (!this.open()) {
      this.open.set(true);
    }
    if (ev.keyCode === ENTER) {
      ev.preventDefault();
      const item = this.keyManager.activeItem;
      this.commit(item ? item.value : this.text$());
    } else if (ev.keyCode === ESCAPE && this.open()) {
      ev.preventDefault();
      this.close();
    }
  }
}
