import {
  ChangeDetectionStrategy,
  Component,
  computed,
  forwardRef,
  input,
  signal,
  viewChild,
} from '@angular/core';
import { FormsModule, NG_VALUE_ACCESSOR } from '@angular/forms';
import { BaseControl } from '@piying/view-angular';
import { MatIconModule } from '@angular/material/icon';
import * as v from 'valibot';
import { SourceOption } from './type';

const PORT_SEGMENT = /^(\d{1,5})(?:-(\d{1,5}))?$/;

function isValidPortSpec(port: string): boolean {
  if (port === '*') {
    return true;
  }
  return port.split(',').every((seg) => {
    const m = PORT_SEGMENT.exec(seg.trim());
    if (!m) {
      return false;
    }
    const start = Number(m[1]);
    if (start < 1 || start > 65535) {
      return false;
    }
    if (m[2] !== undefined) {
      const end = Number(m[2]);
      if (end < 1 || end > 65535 || end < start) {
        return false;
      }
    }
    return true;
  });
}

const hasChildren = (opt: SourceOption) => !!(opt.children || opt.children$$);

/**
 * 源/目标选择器(picker-ref 的 content)。
 *
 * 双栏级联: 左侧分类(User/Group/Ip/...), 右侧该分类的条目(带过滤与自定义输入)。
 * usePort(dst) 时端口独立成底部一栏: 端口输入 + 结果预览 + add 确认,
 * 先选主机再填端口, 两个输入互不干扰。
 */
@Component({
  selector: 'app-source-picker',
  templateUrl: './component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, MatIconModule],
  providers: [
    {
      provide: NG_VALUE_ACCESSOR,
      useExisting: forwardRef(() => SourcePickerFCC),
      multi: true,
    },
  ],
})
export class SourcePickerFCC extends BaseControl {
  static __version = 2;
  templateRef = viewChild.required('templateRef');

  options = input<SourceOption[], SourceOption[] | undefined>([], {
    transform: (input) => input ?? [],
  });
  usePort = input(false);

  #clicked = signal<SourceOption | null>(null);
  query = signal('');
  selected = signal('');
  custom = signal('');
  port = signal('');

  /** 左栏列表: 全部顶层选项(纯值选项点击即选/确认, 分类展开右侧) */
  categories = computed(() => this.options());
  /** 当前展示的分类: 点过的分类, 否则第一个有子项的分类 */
  active = computed(() => {
    const clicked = this.#clicked();
    if (clicked && hasChildren(clicked)) {
      return clicked;
    }
    return this.categories().find(hasChildren);
  });
  items = computed(() => {
    const opt = this.active();
    const list = opt ? (opt.children$$ ? (opt.children$$() ?? []) : (opt.children ?? [])) : [];
    const q = this.query().trim().toLowerCase();
    if (!q) {
      return list;
    }
    return list.filter(
      (item) =>
        (item.label ?? '').toLowerCase().includes(q) || (item.value ?? '').toLowerCase().includes(q),
    );
  });
  showCustom = computed(() => !!this.active()?.define);
  customPrefix = computed(() => this.active()?.prefix ?? '');
  customError = computed(() => {
    const text = this.custom().trim();
    const define = this.active()?.define;
    if (!text || !define) {
      return '';
    }
    const result = v.safeParse(define, text);
    return result.success
      ? ''
      : (result.issues?.map((issue) => issue.message).join('\n') ?? $localize`:@@app.source-picker.invalid:invalid`);
  });
  canCustom = computed(() => !!this.custom().trim() && !this.customError());

  portError = computed(() => {
    const p = this.port().trim();
    if (!p) {
      return '';
    }
    return isValidPortSpec(p) ? '' : $localize`:@@app.source-picker.invalid-port:invalid port`;
  });
  /** 组合出的最终值: host:port。v2 后端要求 acl dst 必须带端口, 端口留空时为 host:*;
   * IPv6(含 CIDR)必须方括号包裹: [fd00::1]:22 / [fd00::/48]:80-443 */
  composed = computed(() => {
    const host = this.selected();
    if (!host) {
      return '';
    }
    const isIPv6 = host.indexOf(':') !== -1 && host.indexOf(':') !== host.lastIndexOf(':');
    const hostPart = isIPv6 && !host.startsWith('[') ? `[${host}]` : host;
    const p = this.port().trim();
    return `${hostPart}:${p || '*'}`;
  });
  canAdd = computed(() => !!this.composed() && !this.portError());

  pickCategory(opt: SourceOption) {
    if (opt.value !== undefined && !hasChildren(opt)) {
      // 纯值选项(如 Any): 无端口模式直接确认; 有端口模式先作为 host 选中
      if (this.usePort()) {
        this.#clicked.set(null);
        this.selected.set(opt.value);
      } else {
        this.#emit(opt.value);
      }
      return;
    }
    this.#clicked.set(opt);
    this.query.set('');
    this.custom.set('');
    this.selected.set('');
  }

  selectItem(item: SourceOption) {
    const value = item.value!;
    if (this.usePort()) {
      this.selected.set(value);
    } else {
      this.#emit(value);
    }
  }

  addCustom() {
    if (!this.canCustom()) {
      return;
    }
    const value = this.customPrefix() + this.custom().trim();
    if (this.usePort()) {
      this.selected.set(value);
      this.custom.set('');
    } else {
      this.#emit(value);
    }
  }

  add() {
    if (!this.canAdd()) {
      return;
    }
    this.#emit(this.composed());
  }

  #emit(value: string) {
    this.valueAndTouchedChange(value);
    this.#reset();
  }

  #reset() {
    this.query.set('');
    this.selected.set('');
    this.custom.set('');
    this.port.set('');
  }
}
