<?php
if (!defined('B_PROLOG_INCLUDED') || B_PROLOG_INCLUDED !== true) die();

/**
 * Шаблон Аспро по кнопке «Войти» открывает окно с логином и паролем Битрикса.
 * Пациенту нужен кабинет, поэтому кнопка просто ведёт на /cabinet/.
 * Сотрудники входят в Битрикс через /bitrix/admin/.
 */
\Bitrix\Main\EventManager::getInstance()->addEventHandler('main', 'OnEpilog', static function () {
    if (defined('ADMIN_SECTION') && ADMIN_SECTION === true) return;
    \Bitrix\Main\Page\Asset::getInstance()->addString(<<<'HTML'
<script data-skip-moving="true">
document.addEventListener('click', function (e) {
  var link = e.target.closest && e.target.closest('a[data-name="auth"][href="/cabinet/"]');
  if (!link) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  location.href = '/cabinet/';
}, true);
</script>
HTML
    );
});
