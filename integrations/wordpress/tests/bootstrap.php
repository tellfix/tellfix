<?php
/**
 * Loads the plugin's classes without WordPress. Each test stubs the
 * WordPress functions it reaches with Brain Monkey (tests/TestCase.php).
 *
 * @package Tellfix
 */

define( 'ABSPATH', __DIR__ . '/' );

require_once dirname( __DIR__ ) . '/vendor/autoload.php';
require_once __DIR__ . '/TestCase.php';
require_once dirname( __DIR__ ) . '/includes/class-tellfix-settings.php';
require_once dirname( __DIR__ ) . '/includes/class-tellfix-output.php';
require_once dirname( __DIR__ ) . '/includes/class-tellfix-admin.php';
