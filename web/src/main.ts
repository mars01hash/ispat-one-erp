import { createApp, watch } from 'vue';
import App from './App.vue';
import { router } from './router';
import './style.css';
import { installTablePager, refreshTablePagers } from './tablePager';
import { store } from './store';

createApp(App).use(router).mount('#app');

// Every data table gets pagination (5 rows by default).
installTablePager();
watch(() => store.lang, refreshTablePagers);
