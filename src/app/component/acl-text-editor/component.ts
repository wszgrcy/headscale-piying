import {
  afterNextRender,
  Component,
  DestroyRef,
  ElementRef,
  forwardRef,
  inject,
  ChangeDetectionStrategy,
} from '@angular/core';
import { BaseControl } from '@piying/view-angular';
import { AmdInit$$ } from '../../monaco-editor/init';
import type { editor } from 'monaco-editor';
import { HttpClient } from '@angular/common/http';
import { NG_VALUE_ACCESSOR } from '@angular/forms';
import { ToastService } from '../../service/toast.service';

@Component({
  selector: 'div[type=acl-editor]',
  templateUrl: './component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [
    { provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => ACLTxtEditorFCC), multi: true },
  ],
})
export class ACLTxtEditorFCC extends BaseControl {
  #eleRef = inject<ElementRef<HTMLElement>>(ElementRef);
  #inited = Promise.withResolvers<editor.IStandaloneCodeEditor>();
  #http = inject(HttpClient);
  #toast = inject(ToastService);
  /** monaco model/editor live in the global service; route changes destroy this component,
   * so they must be disposed here, otherwise the next mount hits
   * "ModelService: Cannot add model because it already exists!" and the editor never renders */
  #instance?: editor.IStandaloneCodeEditor;
  #model?: editor.ITextModel;
  #destroyed = false;
  constructor() {
    super();
    inject(DestroyRef).onDestroy(() => {
      this.#destroyed = true;
      this.#instance?.dispose();
      this.#model?.dispose();
    });
    afterNextRender(() => {
      AmdInit$$()
        .then(() => {
          return this.init();
        })
        .then((i) => {
          // destroyed while the AMD loader was still booting: dispose right away
          if (this.#destroyed) {
            i.dispose();
            return;
          }
          this.#inited.resolve(i);
        });
    });
  }
  override writeValue(value: any): void {
    super.writeValue(value);
    if (this.#destroyed) return;
    this.#inited.promise.then((instance) => {
      if (!this.#destroyed) instance.setValue(JSON.stringify(value ?? {}));
    });
  }
  async init() {
    const modelUri = monaco.Uri.parse('a://b/foo.json');
    // reuse a leaked model (defensive: dispose-on-destroy is the primary path)
    const model = monaco.editor.getModel(modelUri) ?? monaco.editor.createModel(``, 'json', modelUri);
    this.#model = model;
    // the Monaco schema is maintained as a standalone asset (public/acl.json-schema.json)
    this.#http.get('./acl.json-schema.json').subscribe((value) => {
      monaco.languages.json.jsonDefaults.setDiagnosticsOptions({
        validate: true,
        schemas: [
          {
            uri: 'http://acl.json',
            fileMatch: [modelUri.toString()],
            schema: value,
          },
        ],
      });
    });

    const instance = monaco.editor.create(this.#eleRef.nativeElement, {
      model,
      language: 'json',
      minimap: { enabled: false },
      automaticLayout: true,
    });
    this.#instance = instance;

    instance.onDidBlurEditorText(() => {
      // invalid JSON must not throw in the zone (the writeback would be silently lost);
      // Monaco shows the syntax marker, we toast the user and keep the previous model value
      const raw = instance.getValue();
      try {
        this.valueAndTouchedChange(JSON.parse(raw));
      } catch {
        this.#toast.add(
          $localize`:@@app.acl-text-editor.invalid-json:Editor content is not valid JSON, the form model keeps the last valid value`,
          { type: 'error' },
        );
      }
    });

    return instance;
  }
}
