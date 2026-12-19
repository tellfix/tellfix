<?php
/**
 * Plugin Name:       Tellfix
 * Plugin URI:        https://tellfix.app/install/wordpress
 * Description:       Adds the Tellfix bug report and feedback widget to your site. Visitors mark what broke on the page; you get a screenshot, the browser and the console errors.
 * Version:           1.0.0
 * Requires at least: 6.0
 * Requires PHP:      7.4
 * Author:            Tellfix
 * Author URI:        https://tellfix.app
 * License:           GPL-2.0-or-later
 * License URI:       https://www.gnu.org/licenses/gpl-2.0.html
 * Text Domain:       tellfix
 *
 * @package Tellfix
 */

/*
 * This program is free software; you can redistribute it and/or modify it
 * under the terms of the GNU General Public License as published by the Free
 * Software Foundation; either version 2 of the License, or (at your option)
 * any later version.
 *
 * This program is distributed in the hope that it will be useful, but WITHOUT
 * ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or
 * FITNESS FOR A PARTICULAR PURPOSE. See the GNU General Public License for
 * more details.
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

define( 'TELLFIX_VERSION', '1.0.0' );

require_once __DIR__ . '/includes/class-tellfix-settings.php';
require_once __DIR__ . '/includes/class-tellfix-output.php';
require_once __DIR__ . '/includes/class-tellfix-admin.php';

Tellfix_Output::register();

if ( is_admin() ) {
	Tellfix_Admin::register( plugin_basename( __FILE__ ) );
}
