import { Signal } from '@angular/core';
import * as v from 'valibot';

export interface SourceOption {
  label?: string;
  value?: string;
  children$$?: Signal<SourceOption[]>;
  children?: SourceOption[];
  prefix?: string;
  /** 自定义输入的校验 schema */
  define?: v.BaseSchema<any, any, any>;
}
