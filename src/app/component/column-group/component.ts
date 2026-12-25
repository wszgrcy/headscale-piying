import {
  Component,
  computed,
  inject,
  input,
  signal,
  viewChild,
  ChangeDetectionStrategy,
  DestroyRef,
} from '@angular/core';
import { PiyingViewGroupBase, PiyingView, PI_INPUT_OPTIONS_TOKEN } from '@piying/view-angular';
import { ValueEvent } from '@piying/view-angular-core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MatIconModule } from '@angular/material/icon';
import { SelectorlessOutlet } from '@cyia/ngx-common/directive';
import { NgTemplateOutlet } from '@angular/common';
import { PurePipe } from '@cyia/ngx-common/pipe';
@Component({
  selector: 'app-column-group',
  templateUrl: './component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatIconModule, SelectorlessOutlet, NgTemplateOutlet, PurePipe],
})
export class ArrayGroupFGC extends PiyingViewGroupBase {
  static __version = 2;
  templateRef = viewChild.required('templateRef');
  PiyingView = PiyingView;
  addDefine = input();
  parentPyOptions = inject(PI_INPUT_OPTIONS_TOKEN, { optional: true });
  private readonly destroyRef = inject(DestroyRef);
  /**
   * 新项控件的 value$$ 在 reset(置为校验不通过的 undefined)后会保留上一次合法值,
   * 删除条目后再次选择同一个值时 value$$ 信号不变、modelChange 不再发射,
   * 导致「加不进数组、+ 按钮一直灰」。
   * 因此首次 modelChange 后改为直接订阅 valueEvent$$(view),
   * 它对每次用户交互都触发,与值是否变化无关。
   */
  private watching = false;

  schemaOptions$$ = computed(() => {
    return {
      schema: this.addDefine() ?? this.field$$().form.control!.config$().groupValueSchema,
      options: {
        ...this.parentPyOptions!(),
        context: {
          ...this.parentPyOptions!().context,
        },
      },
      selectorless: true,
    };
  });

  modelOutput = (newItem: any) => {
    return {
      modelChange: (value: any) => {
        if (this.watching) {
          return;
        }
        const control = (newItem.componentInstance as PiyingView | undefined)?.form$$?.();
        if (!control || value === undefined || value === null || value === '') {
          return;
        }
        this.watching = true;
        this.addItem(control, value);
        control.valueEvent$$
          .pipe(takeUntilDestroyed(this.destroyRef))
          .subscribe((event: unknown) => {
            if (event !== ValueEvent.view) {
              return;
            }
            if (!control.valueNoError$$()) {
              return;
            }
            const next = control.value$$();
            if (next === undefined || next === null || next === '') {
              return;
            }
            // 同步 reset 会覆盖组件稍后写回的显示值,放到微任务里加项并清空
            queueMicrotask(() => this.addItem(control, next));
          });
      },
    };
  };

  private addItem(control: any, value: any) {
    const index = this.children$$().length;
    this.field$$().action.set(value, index);
    control.reset();
  }

  removeItem(index: number) {
    this.field$$().action.remove(index);
  }
}
