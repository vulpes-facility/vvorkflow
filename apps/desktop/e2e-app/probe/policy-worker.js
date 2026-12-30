// The app core gives the script of this worker a policy header.
import { listen } from './work.js'
listen(() => Object.getOwnPropertyNames(self).length + ' names')
