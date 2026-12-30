import { kept, lockDown } from './lockdown.js'
import { listen } from './work.js'
lockDown()
listen(() => ({ kept, names: Object.getOwnPropertyNames(self).length }))
