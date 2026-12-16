# Camera Target Lock (`talesshift/camera_target_lock`)

Mod para **Longshot 4.1** (*The Legend of Zelda: Ocarina of Time* nativo no PC) com o objetivo de fazer o **lock-on de alvo (Z/L-Target)** do Link selecionar alvos na direção para onde a **câmera está apontando**, em vez da direção para onde o corpo do Link está virado.

## Objetivo técnico (Plano 3 — Hook nativo no sistema de Attention)
* Investigar no fork do Longshot onde o sistema de *Attention* lê a direção/frente do Link para pontuar e selecionar alvos.
* Prototipar e validar via `sites.toml` (`hooks.unsafe`) e/ou expor suporte nativo na API de mods do Longshot.

## Comandos úteis (usando a build isolada em `../build`)

```powershell
# Validar manifesto, lint e estrutura do mod
..\build\longshot-builder-v4.1.0-windows-x64.exe mod check .

# Rodar testes headless (fake game)
..\build\longshot-builder-v4.1.0-windows-x64.exe mod test .

# Rodar o jogo com o mod em modo dev (hot-reload)
..\build\longshot-builder-v4.1.0-windows-x64.exe --profile ..\build\profile mod run . --eval
```
