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
        let form = (newItem.componentInstance as PiyingView).form$$()!;
        const index = this.children$$().length;
        this.field$$().action.set(value, index);
        form.reset();
      },
    };
  };

  removeItem(index: number) {
    this.field$$().action.remove(index);
  }
}
