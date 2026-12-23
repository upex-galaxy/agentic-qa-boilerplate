/**
 * @fileoverview L3 example flow: open the home page. Copy it per resource
 * (`bookings.flow.ts`, `search.flow.ts`) and keep one class per resource.
 */

import { FlowBase } from '../../core/flow-base.ts';

export class HomeFlow extends FlowBase {
  run(): void {
    const response = this.get('/', 'GET /');
    this.expect(response, 'home', {
      'status is 200': r => r.status === 200,
      'body is not empty': r => typeof r.body === 'string' && r.body.length > 0,
    });
    this.think();
  }
}
