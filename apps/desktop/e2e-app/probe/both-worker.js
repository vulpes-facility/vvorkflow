// Both: the policy header of the app core, and the names removed.
import { kept, lockDown } from './lockdown.js'
import { listen } from './work.js'
lockDown()
listen(() => ({ kept, names: Object.getOwnPropertyNames(self).length }))
