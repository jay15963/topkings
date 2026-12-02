# TopKings no Android (M3)

O app Android é o mesmo export estático (`out/`) embrulhado pelo **Capacitor 9** num WebView
(`https://localhost`, IndexedDB e service worker funcionam como no navegador; saves e slots nomeados
ficam no aparelho). Sem servidor, sem código nativo próprio.

Arquivos: `capacitor.config.json` (appId `io.github.jay15963.topkings`, `webDir: "out"`), scripts
`android:*` em `package.json`. A pasta `android/` é gerada pelo `android:setup` e deve ser commitada
depois de gerada (ícones/splash podem ser ajustados lá).

## Pré-requisitos (uma vez)

1. **JDK 21** (o Capacitor 9 / AGP 8.x não roda com Java 8). Defina `JAVA_HOME` para ele.
2. **Android Studio** (ou só as command-line tools) com Android SDK Platform 35 e Build-Tools 35.
   Defina `ANDROID_HOME` (Windows: `%LOCALAPPDATA%\Android\Sdk`).
3. Node 20+ (já usado pelo projeto).

## Passos exatos

```bash
# 1. Instala @capacitor/cli, core e android e gera a pasta android/ (uma vez)
npm run android:setup

# 2. Build estático SEM base path (o WebView serve na raiz) + copia out/ para android/
#    Garanta que NEXT_PUBLIC_BASE_PATH NÃO está definido no ambiente.
npm run android:sync

# 3a. APK de debug (sai em android/app/build/outputs/apk/debug/app-debug.apk)
npm run android:build

# 3b. ou abre no Android Studio (Run ▶ num aparelho/emulador, Build > Generate Signed Bundle)
npm run android:open
```

Instalar no aparelho conectado por USB (depuração USB ligada):

```bash
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
```

## Ajustes depois do `android:setup`

- `android/app/src/main/AndroidManifest.xml`, na `<activity>`: `android:screenOrientation="sensorLandscape"`
  (o jogo é paisagem; retrato pausa e salva) e `android:configChanges` já vem do template.
- Ícone: `npx @capacitor/assets generate --android` a partir de `public/icons/icon-512.png`
  (opcional; sem isso fica o ícone padrão do Capacitor).
- Release: gere um keystore (`keytool -genkey -v -keystore topkings.jks -alias topkings -keyalg RSA -keysize 2048 -validity 10000`),
  **nunca** o commite, e assine pelo Android Studio (Generate Signed Bundle / APK).

## Notas

- Cada mudança no jogo: `npm run android:sync` de novo (não precisa refazer o setup).
- O GitHub Pages continua igual: o build de Pages usa `NEXT_PUBLIC_BASE_PATH=/topkings`; o do Android, vazio.
- Alternativa sem Capacitor: Trusted Web Activity (`npx @bubblewrap/cli init --manifest https://jay15963.github.io/topkings/manifest.webmanifest`),
  que abre o PWA publicado no Chrome em tela cheia. Não configurada aqui.
